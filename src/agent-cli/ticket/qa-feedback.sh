#!/usr/bin/env bash
# Description: Read why QA sent a blocked ticket back, and send it back to build when QA reports failed acceptance criteria or tests — ticket:qa-feedback <project> <ticket-key> <variation>.
set -euo pipefail

# grouped-blocked's QA Feedback, its first step after counting its attempts.
# QA Testing (grouped-qa's qa-testing, a step marked is-qa) waits while the
# ticket system says In Testing; a QA engineer who fails the ticket comments
# why (the failed acceptance criteria, the failing test, what it expected and
# got) and moves it off In Testing (In Progress, say), and the QA step exits
# to Blocked — whose paired status, On Hold, then replaces QA's. Before this,
# Blocked read only that status, found nothing to fix ("Jira status set
# upstream") and asked the operator to move the ticket back to In Testing,
# QA's comment never read.
#
# Here (qa-feedback.js says how): the block is QA's when the variation entered
# Blocked from an is-qa step with QA's own status — the one the ticket had as
# it moved into Blocked (ticket-system-status-was, kept on that change by
# sprint.bash's sync_paired_status), else its status now — neither Done nor In
# Testing. QA's comments are those since the variation last entered the QA
# step, refreshed first from Jira for a Jira project (the downloader syncs
# comments only every so often; acli, ticket:sync-jira-comments; a fetch that
# fails keeps what was synced), from work/<KEY>/jira-comments.json — their
# dates read from Jira's REST API with the jira work source's api-email and
# api-token (jira.js fetchComments; acli prints none).
#
# Exits:
#   0  QA's latest comment reports a failure in the ticket's own work: the
#      feedback (QA's status and comments) goes into the variation's
#      execution-plan-<variation>.md as an "## Own-branch fix" section, which
#      Generate Solution reads first, and the change log; it prints {
#      own-branch-fix: true, own-branch-source: "qa", qa-sent-back: true,
#      qa-status, qa-comment, summary, resume-at (Generate Solution's group,
#      as ticket:own-branch-fix's: fix-resume-step.js), resume-source,
#      resume-why, resume-ignored, ai-feedback-short: null, ai-feedback-long:
#      null }: control (engine.js ownBranchFix) resumes the ticket there, its
#      visit counts restarted, and the ticket system follows the step's paired
#      status (In Progress); ticket:fix-attempts counts it, so a ticket QA
#      keeps failing reaches the operator after three.
#      A QA status of In Testing (the QA step's visits ran out, QA never
#      moved it) is sent back so too when QA's latest comment since it
#      entered QA reports a failure: a QA block whose comment reports
#      failures never goes back to QA Testing.
#      Also exit 0 when QA passed the ticket: its QA status is one the QA
#      steps wait on until Done (engine.js qaPassedStatuses: In Acceptance,
#      the QA step's qa-passed-statuses) — { needs-fix: false, qa-passed:
#      true, qa-status, summary }, logged: the run is done, nothing written to
#      the plan, no fix attempt counted, and the ticket follows its return-to
#      step back to QA, where QA Testing waits for Done (sync_paired_status
#      puts the passed status back on the ticket system, not In Testing).
#   4  QA's block, but no comment since it entered QA, or its latest comment
#      waits on something outside the code (an account, access, another
#      ticket, a person) or reports no failure: the operator's — Blocked for
#      Human, its feedback QA's status and comment (ai-feedback-short/-long),
#      logged in the change log. Also (qa-set-failed: true) when the
#      harness's own move to the QA group's paired status (In Testing) was
#      refused by the ticket system since the ticket entered QA (the ticket's
#      ticket-system-status-failed, ticket:set-ticket-system-status; Confirm
#      QA's Status tried it again): QA never had the ticket, so its status
#      and comments are not read as QA's.
#   3  not QA's block (another step's, a QA status of Done, or In Testing
#      with no failure reported): { qa-sent-back: false, qa-why }, nothing
#      written; Blocked goes on (Check First, Troubleshoot) as before.
#   1  bad arguments, an unknown ticket or variation.
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../vm.bash"
source "$here_vm/code.bash"
source "$here_vm/work.bash"
source "$here_vm/ticket-system.bash"

command=ticket:qa-feedback
[[ $# -eq 3 ]] || { echo "usage: $command <project> <ticket-key> <variation>" >&2; exit 1; }
project="$1" key="$(upper "$2")" variation="$3"
variation_exists "$command" "$project" "$key" "$variation"
found="$(variation_field . "$command" "$project" "$key" "$variation")"
status="$(jq -r --arg key "$key" 'first((.features, .bugs, .spikes) // [] | .[] | select(.key | ascii_downcase == ($key | ascii_downcase))) | .["ticket-system-status"] // empty' "$(sprint_file "$command" "$project")")"
failed="$(jq -c --arg key "$key" 'first((.features, .bugs, .spikes) // [] | .[] | select(.key | ascii_downcase == ($key | ascii_downcase))) | .["ticket-system-status-failed"] // null' "$(sprint_file "$command" "$project")")"
engine="$(jq -r '.["execution-state-engine"] // empty' "$projects/$project/project.json")"
files="$(engine_files "$project" | jq -Rsc 'split("\n") | map(select(. != ""))')"
folder="$(ticket_folder "$command" "$project" "$key")"

# reading <comments-json> — qa-feedback.js's verdict.
reading() {
  jq -nc --argjson variation "$found" --arg status "$status" --arg engine "$engine" --argjson files "$files" --argjson comments "$1" --argjson failed "${failed:-null}" \
    '{ variation: $variation, status: (if $status == "" then null else $status end), engine: $engine, engineFiles: $files, comments: $comments, failed: $failed }' \
    | node "$here_vm/ticket/qa-feedback.js"
}
comments_of() { jq -c 'if type == "object" then . else {} end' "$folder/jira-comments.json" 2>/dev/null || echo '{}'; }

not_qa() {
  jq -c '{ "qa-sent-back": false, "qa-why": .why }' <<< "$verdict"
  echo "$command: not QA's block: $(jq -r .why <<< "$verdict")" >&2
  exit 3
}
verdict="$(reading "$(comments_of)")"
# QA passed it (a status the QA steps wait on until Done: In Acceptance): no send-back, nothing for the operator, no agent.
if [[ "$(jq -r '.passed // false' <<< "$verdict")" == true ]]; then
  qa_status="$(jq -r .status <<< "$verdict")" why="$(jq -r .why <<< "$verdict")"
  blocked_log "$project" "$key" "$variation" "QA Feedback" "QA passed the ticket: $why. Not QA sending it back, and nothing for the operator: back to QA ($(jq -r .at <<< "$verdict")) to wait for Done, the ticket system left at $qa_status."
  jq -nc --arg status "$qa_status" --arg why "$why" \
    '{ "needs-fix": false, "qa-sent-back": false, "qa-passed": true, "qa-status": $status, "qa-why": $why,
       summary: "QA passed it (\($status)); back to QA to wait for Done", "ai-feedback-short": null, "ai-feedback-long": null }'
  exit 0
fi
# recheck: In Testing as it was blocked with no failure in the comments synced so far — read again once refreshed.
[[ "$(jq -r .qa <<< "$verdict")" == true || "$(jq -r '.recheck // false' <<< "$verdict")" == true ]] || not_qa

# QA's comments refreshed from Jira (an off-board ticket has none to fetch).
refreshed=""
prefix="$(off_board_prefix "$command" "$project")"
if [[ "$(ticket_system "$command" "$project")" == jira && ( -z "$prefix" || "$key" != "$prefix-"* ) && "${ACLI_DISABLED:-}" != 1 ]]; then
  tmp="$(mktemp)"
  if node --input-type=module -e '
      import { execFile } from "node:child_process";
      import { readFileSync, writeFileSync } from "node:fs";
      const { fetchComments, restOf } = await import(process.argv[1]);
      const run = (file, args) => new Promise((resolve, reject) => execFile(file, args, { maxBuffer: 64 * 1024 * 1024 }, (e, out, err) => (e ? reject(new Error(err.trim() || e.message)) : resolve(out))));
      let rest = null;
      try { rest = restOf((JSON.parse(readFileSync(process.argv[4], "utf8"))["work-sources"] ?? []).find(s => s.type === "jira" && s.url)); } catch { /* no dates from REST */ }
      writeFileSync(process.argv[3], JSON.stringify({ comments: await fetchComments({ key: process.argv[2], rest }, run) }));' \
      "$here_vm/../downloader/jira.js" "$key" "$tmp" "$projects/$project/project.json" 2>"$tmp.err" \
    && "$here_vm/ticket/sync-jira-comments.sh" "$project" "$key" "$tmp" >/dev/null 2>>"$tmp.err"; then
    verdict="$(reading "$(comments_of)")"
  else
    refreshed=" (QA's comments could not be fetched again, so those last synced were read: $(head -c 300 "$tmp.err" | tr '\n' ' '))"
  fi
  rm -f "$tmp" "$tmp.err"
fi
[[ "$(jq -r .qa <<< "$verdict")" == true ]] || not_qa

# The harness's own move to In Testing never took: the status QA Testing read was not QA's. The operator's.
if [[ "$(jq -r '.["set-failed"] // false' <<< "$verdict")" == true ]]; then
  why="$(jq -r .why <<< "$verdict")"
  short="The harness could not move the ticket to In Testing"
  long="QA never had this ticket: $why. Move the ticket to In Testing in the ticket system yourself (or fix what refused it: its workflow's transitions, the signed-in account's permissions), then choose Resolved; QA Testing waits for QA from there."
  blocked_log "$project" "$key" "$variation" "QA Feedback" "Not QA's: $long"
  jq -nc --arg status "$(jq -r '.status // ""' <<< "$verdict")" --arg short "$short" --arg long "$long" --arg why "$why" \
    '{ "qa-sent-back": false, "qa-set-failed": true, "qa-status": (if $status == "" then null else $status end), "qa-comment": null, "qa-why": $why, summary: $short, "ai-feedback-short": $short, "ai-feedback-long": $long }'
  exit 4
fi

qa_status="$(jq -r '.status // "not known"' <<< "$verdict")"
said="$(jq -r '[.comments[] | "\(.author // "someone"), \(.created // "?"):\n\(.body)"] | join("\n\n") | .[0:6000]' <<< "$verdict")"
newest="$(jq -r '.comments[0].body // ""' <<< "$verdict")"
why="$(jq -r .why <<< "$verdict")"
at="$(jq -r .at <<< "$verdict")"

if [[ "$(jq -r '.["send-back"]' <<< "$verdict")" == true ]]; then
  resume="$(jq -nc --arg project "$project" --arg ticket "$key" --argjson variation "$found" --arg engine "$engine" --argjson files "$files" \
    '{ project: $project, ticket: $ticket, variation: $variation, engine: $engine, engineFiles: $files, declared: "generate-solution",
       declaredBy: "Blocked'"'"'s QA feedback (QA sent it back) declares" }' | node "$here_vm/ticket/fix-resume-step.js")"
  attempt="$(jq -r '(.["own-branch-fixes"] // 0) + 1' <<< "$found")"
  section="$(printf '## Own-branch fix (%s, Blocked, variation %s, attempt %s): QA sent it back\n\nQA moved the ticket to %s from In Testing (%s) and said:\n\n%s\n\nStep added: fix what QA reports in this ticket'"'"'s own merge requests (Generate Solution) — each failed acceptance criterion and failing test it names, at the file and line it names — and make the automated tests cover it; then carry on with this plan'"'"'s own work.' \
    "$(date -u +%Y-%m-%d)" "$variation" "$attempt" "$qa_status" "$at" "$(sed 's/^/> /' <<< "$said")")"
  plan="$folder/execution-plan-$variation.md"
  [[ ! -s "$plan" ]] || section=$'\n'"$section"
  append_line "$plan" "$section"
  blocked_log "$project" "$key" "$variation" "QA Feedback" "QA sent the ticket back from $at (ticket system: $qa_status). $why$refreshed. Its comments, newest first:"$'\n'"$(sed 's/^/> /' <<< "$said")"$'\n'"Recorded in execution-plan-$variation.md's Own-branch fix section; back to Generate Solution's group ($(jq -r '.["resume-at"] // "the step it blocked at"' <<< "$resume")), the visit counts restarted."
  jq -c --arg status "$qa_status" --arg comment "$newest" --arg plan "execution-plan-$variation.md" \
    '{ "own-branch-fix": true, "own-branch-source": "qa", "own-branch-why": "QA sent it back", "qa-sent-back": true, "qa-status": $status, "qa-comment": $comment,
       summary: "QA sent it back (\($status)): \($comment | split("\n")[0] | .[0:100])", "plan-revised": $plan } + . + { "ai-feedback-short": null, "ai-feedback-long": null }' <<< "$resume"
  exit 0
fi

if [[ -n "$newest" ]]; then
  short="QA set $qa_status: $(head -n 1 <<< "$newest" | cut -c 1-100)"
  long="QA moved the ticket off In Testing to $qa_status at $at, and it is not a failure for the agents to fix ($why). QA's comments since it entered QA, newest first:"$'\n\n'"$said"$'\n\n'"Do what QA waits on, then move the ticket back to In Testing in the ticket system and choose Resolved; or, if QA reports a defect after all, choose Resolved with build as the step."
else
  short="QA set $qa_status with no comment"
  long="QA moved the ticket off In Testing to $qa_status at $at with no comment since it entered QA$refreshed. Ask QA why; then move it back to In Testing and choose Resolved, or send it back to build with what QA reports in its change log."
fi
blocked_log "$project" "$key" "$variation" "QA Feedback" "QA's block, for the operator: $why$refreshed. $long"
jq -nc --arg status "$qa_status" --arg comment "$newest" --arg short "$short" --arg long "$long" --arg why "$why" \
  '{ "qa-sent-back": false, "qa-status": $status, "qa-comment": (if $comment == "" then null else $comment end), "qa-why": $why, summary: $short, "ai-feedback-short": $short, "ai-feedback-long": $long }'
exit 4
