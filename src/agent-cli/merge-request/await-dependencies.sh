#!/usr/bin/env bash
# Description: Wait until every merge request the ticket's merge requests depend on in another repository is merged, saying what each needs — merge-request:await-dependencies <project> <ticket-key> <variation>.
set -euo pipefail

# Build's gate before its tests (ASS-335; grouped-build's Await Sequential Merge
# (ASS-363's name), a timer step whose waiting exit is 2). A planned
# merge request depending on one in its own repository is stacked on that
# one's branch (refresh_merge_requests, merge-requests.bash), so its tests
# see the change; one depending on a merge request in another repository is
# not — its tests run against what that repository has published, which
# lacks the change (an image, a package) until the dependency merges and its
# pipeline publishes it. Tested before then, they fail on nothing Generate
# Solution can fix, and the ticket loops between Automated Testing and
# Generate Solution.
#
# So: each merge request not Closed or Merged whose depends-on names one in
# another repository that is neither Merged nor Closed (Closed: control's
# "nothing to wait for", as for a base; MR_DEPS's unmerged_deps, which
# merge-request:check shares) is waiting. With none recorded, it
# passes at once, asking no forge (most tickets: no merge request depends on
# another repository's). Otherwise every one is read from its forge first
# (refresh_merge_requests: statuses recorded, bases retargeted) and the
# question asked again. Prints { waiting: [{ id, repository, "depends-on":
# { id, repository, status, key, url }, needs }] }.
#
# needs (ASS-359) says why the dependency is not merging — what a person or
# an agent must do — in this order: "not-created" (planned, never opened),
# "draft", "build-failed" (its head pipeline failed or was canceled; on
# GitHub a failed check), "open-threads" (unresolved blocking threads; on
# GitHub changes requested), "review-comments" (ASS-361: a reviewer's plain
# comment — not a thread — posted after its latest commit and not yet
# answered by the harness, mr_review_comments: a GitLab note that is not
# resolvable, a GitHub issue comment or review body, by anyone but the
# project's push account or the host's own login), "needs-rebase" (conflicts,
# or behind its target), "needs-approval" (approvals still required: GitLab's
# approvals_left, GitHub's review decision), and "pipeline-running" (ASS-523,
# after draft: a GitLab head pipeline created, waiting_for_resource, preparing,
# pending, running or scheduled — not merged early, exit 5, until it is done;
# no agent's to act on); [] when it only waits to be
# merged (set to auto-merge, say). The reasons are mr_view's, as
# merge-request:check reads them; the approvals, the failed jobs' names and
# the review comments are asked of the forge only for a dependency that waits.
# ASS-517: a GitLab dependency whose open threads a reviewer holds, each
# answered by the harness last, with at most its review gate failed
# (mr_reviewer_held, as merge-request:check) has neither open-threads nor that
# build-failed, so it waits (exit 2), not sent to Address MR Feedback.
#
# Exits:
#   0  none waits;
#   2  one waits (the step's waiting-exit-code: polled again on its timer,
#      no failure) — needs or none;
#   3  one waits on a dependency that was never created: every dependency
#      here is a planned merge request of this same variation, so it is
#      one Generate Solution never opened (killed before it got there, say)
#      and nothing but Generate Solution will. grouped-build sends exit 3
#      back to Generate Solution, under that step's max-visits, then
#      Blocked. A note in execution-plan-<variation>.md tells it which;
#   4  (ASS-361) one waits on a dependency with feedback of its own to act
#      on — open-threads, review-comments, build-failed or needs-rebase —
#      and none was never created (3 first). The dependency is the
#      variation's own merge request, and nothing else in Build acts on its
#      review (Release's Address Merge Request Feedback comes after the very
#      tests that wait): grouped-build sends exit 4 to its own Address Merge
#      Request Feedback (check-on-merge-request-build-grouped, in the VM), which
#      comes back here once its turn is complete, under its max-visits (3),
#      then Blocked. A note in execution-plan-<variation>.md names which and
#      what each needs. Each Open merge request's head is then its
#      checked-head, its feedback-acted cleared (ASS-505, as merge-request:check
#      does): the round's start, so grouped-build's Check the Feedback Round
#      (merge-request:feedback-round) tells a no-op round, not counted. A
#      build-failed this step already sent at that head (its kept needs had
#      it), nothing acted on since (feedback-acted), is not sent again: polled
#      (2), the operator told a new commit sends it back (ASS-523: a reply alone
#      is no change) — unless its failed pipeline is another than the one
#      recorded at the round's start (build-failed-pipeline, MR_PIPELINE: one
#      that failed after the round, a retry's say), which no agent has seen:
#      sent once more (4). A draft or an approval alone is no agent's to act
#      on: still 2, polled — unless merged early (5). Nor (ASS-482) is a
#      build-failed whose pipeline has no failed job or bridge to show
#      (mr_failed_jobs: [] — a canceled one, say): polled (2), the operator
#      told its pipeline's URL;
#   5  (ASS-365) merged early: control set MERGES_AWAITED=1 (a step of the
#      variation's status chain says merges-awaited: true), the ticket has
#      one variation in play, and one waits on a dependency with nothing
#      never created (3) or of its own to act on (4) — a draft, an approval,
#      or nothing but the merge. grouped-build sends exit 5 to Merge the
#      Awaited (engines/grouped-merge, the merge loop) over the dependencies
#      waited on, whose planned ids it prints as "merge-request-ids": Code
#      Review and Security Review at their head commits, out of draft,
#      auto-merge, merged. A note in execution-plan-<variation>.md names them.
#      With more than one variation in play none is merged early: 2 or 4 as
#      without the flag, and the feedback says why, even for a dependency
#      that only waits to merge. Without MERGES_AWAITED, never 5;
#      (3, ASS-424) also, before anything else and asking no forge, while a
#      merge request a build step planned mid-build (ticket:add-merge-request:
#      its row has planned-by) is Not Created, whether or not another depends
#      on it: prints { waiting: [], "not-created": [{ id, repository,
#      planned-by }] }, the operator told which;
#   6  (ASS-523) one waits on a dependency this step already sent at its
#      unchanged head (left, as above), whose open threads are each answered
#      by the harness last and whose pipeline failed beyond the review gate
#      (mr_reviewer_held's beyond-gate), with nothing never created (3) or of
#      its own (4): nothing is left for an agent. Prints "operator-needed":
#      true with ai-feedback-short/-long naming it, its failed jobs and
#      threads, and the ticket's open blocking questions; never 5. grouped-build
#      sends exit 6 to Blocked for Human (Operator Needed). A note in
#      execution-plan-<variation>.md names it;
#   1  any other failure — the ticket or variation missing, a forge call
#      failing — matching no exit, so the step tries again.
#
# The operator is told (ASS-359): while any dependency it waits on needs
# something, the variation's ai-feedback-short and -long (as
# ticket:set-ai-feedback writes them; the TUI's Health) name each one by
# repository, key and url and say what it needs in plain words — "acme/api
# !12 (url): is a draft; its pipeline failed (lint); it needs 1 approval" —
# a review comment as "it has a review comment from sam", and, on exit 4,
# that the ticket went to Address Merge Request Feedback (ASS-361).
# The needs last written are kept on the variation as
# awaited-dependency-needs { needs, feedback }, so the feedback is written —
# and said once on stderr, which control's log keeps — only when they
# change (or the feedback was replaced since), not on every poll. Once
# nothing needs action (only waiting to merge, or nothing waiting) the
# feedback is cleared, when it is still the one written here, and the kept
# needs dropped.
#
# It waits for the merge only: a dependency whose repository publishes on a
# later pipeline (a promotion after the merge) may still be publishing when
# the tests run.
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../merge-requests.bash"
# Any failure exits 1, never a command's own status: jq's 2, 3 or 4 would read as waiting, never created or feedback to act on.
set -E
trap 'exit 1' ERR

[[ $# -eq 3 ]] || { echo "usage: merge-request:await-dependencies <project> <ticket-key> <variation>" >&2; exit 1; }
command=merge-request:await-dependencies project="$1" key="$(upper "$2")" variation="$3"

# Each waiting pair: the dependent's id and repository, the dependency's row ("depends-on") and its index in MRS (at).
WAITING="$MR_DEPS"'
  . as $all
  | [ $all[] | select(.id != null and (done | not)) as $m
      | $m | unmerged_deps($all)[]
      | select(.repository != $m.repository) as $d
      | { id: $m.id, repository: $m.repository, "depends-on": ($d | { id, repository, status, key, url }),
          at: first(range($all | length) as $k | select($all[$k].id == $d.id) | $k) } ]'

# record_feedback <needs-json|null> <short> <long> — the operator's feedback written only when the needs or its words changed.
record_feedback() {
  local needs="$1" short="$2" long="$3" was
  was="$(variation_field '{ kept: .["awaited-dependency-needs"], long: .["ai-feedback-long"] }' "$command" "$project" "$key" "$variation")"
  if [[ "$needs" != null ]]; then
    jq -e --argjson needs "$needs" --arg long "$long" '.kept != null and .kept.needs == $needs and .long == .kept.feedback and .long == $long' <<< "$was" >/dev/null && return 0
    update_whole_ticket "$command" "$project" "$key" --arg name "$variation" --argjson needs "$needs" --arg short "$short" --arg long "$long" '
      .variations |= map(if .name != $name or .["is-deleted"] then . else
        .["ai-feedback-short"] = $short | .["ai-feedback-long"] = $long | .["awaited-dependency-needs"] = { needs: $needs, feedback: $long } end)'
    echo "$command: $key $variation: $long" >&2
  elif jq -e '.kept != null' <<< "$was" >/dev/null; then
    update_whole_ticket "$command" "$project" "$key" --arg name "$variation" '
      .variations |= map(if .name != $name or .["is-deleted"] then . else
        (if .["ai-feedback-long"] == .["awaited-dependency-needs"].feedback then .["ai-feedback-short"] = null | .["ai-feedback-long"] = null else . end)
        | del(.["awaited-dependency-needs"]) end)'
    echo "$command: $key $variation: no dependency in another repository needs action now" >&2
  fi
}

MRS="$(variation_field '.["merge-request"] // []' "$command" "$project" "$key" "$variation")"
# None waiting, as recorded or once read from the forge: any feedback of this step's cleared, exit 0.
none_waiting() { record_feedback null "" ""; echo '{"waiting":[]}'; exit 0; }
# One a build step planned mid-build (ASS-424, ticket:add-merge-request: planned-by) and not yet created: back to
# Generate Solution (exit 3) whether or not another depends on it, asking no forge — the ticket needs it, and
# nothing but Generate Solution builds it. The operator told which (once, as any needs), the execution plan noted.
unbuilt="$(jq -c '[.[] | select(.["planned-by"] != null and .status == "Not Created") | { id, repository, "planned-by" }]' <<< "$MRS")"
if [[ "$unbuilt" != '[]' ]]; then
  said="$(jq -r 'map("MR \(.id) (\(.repository // "" | rtrimstr(".git") | sub("^[a-z]+://[^/]+/"; "")))") | join(", ")' <<< "$unbuilt")"
  record_feedback "$(jq -c 'map({ id, key: null, needs: ["not-created"] })' <<< "$unbuilt")" "Never created: $said; back to Generate Solution" \
    "$(jq -r 'map("MR \(.id) was planned mid-build by \(.["planned-by"].step // "a build step") (\(.["planned-by"].why // "no reason given")) and never created.") | join(" ")' <<< "$unbuilt") The ticket goes back to Generate Solution to build it."
  jq -c '{ waiting: [], "not-created": . }' <<< "$unbuilt"
  plan_note "$project" "$key" "$variation" "$said planned mid-build and never created: back to Generate Solution to build it and record it (merge-request:create)."
  exit 3
fi
waiting="$(jq -c "$WAITING" <<< "$MRS")"
[[ "$waiting" != '[]' ]] || none_waiting
refresh_merge_requests "$command" "$project" "$key" "$variation"
waiting="$(jq -c "$WAITING" <<< "$MRS")"
[[ "$waiting" != '[]' ]] || none_waiting

# ASS-517: an Open GitLab dependency whose open threads a reviewer holds, each answered by us last, and whose failed
# jobs, if any, are only its review gate (mr_reviewer_held, as merge-request:check, ASS-508) loses open-threads (and
# that build-failed) from its view, so it waits (exit 2), not sent to Address Merge Request Feedback each poll.
gates=""
for at in $(jq -r --argjson views "$VIEWS" --argjson mrs "$MRS" '[.[].at] | unique[]
    | select($mrs[.].status == "Open" and $mrs[.].key != null and any($views[.].reasons[]?; . == "open-threads"))' <<< "$waiting"); do
  [[ -n "$gates" ]] || gates="$(review_gate_jobs "$command" "$projects/$project/project.json")" || exit 1
  hold="$(mr_reviewer_held "$command" "$at" "$(jq -c ".[$at]" <<< "$VIEWS")" "$project" "$gates")"
  # ASS-523: its threads so held but a job beyond the gate failed: reasons kept (sent once), its threads noted for the operator wait.
  [[ "$hold" == null ]] || VIEWS="$(jq -c --argjson i "$at" --argjson h "$hold" 'if $h["beyond-gate"] then .[$i]["held-threads"] = $h.threads
    else .[$i].reasons -= ["open-threads"] + (if $h["build-failed"] then ["build-failed"] else [] end) end' <<< "$VIEWS")"
done

# This step's needs as last kept: a build-failed already sent at an unchanged head is polled, not sent again (ASS-505).
kept="$(variation_field '.["awaited-dependency-needs"].needs // []' "$command" "$project" "$key" "$variation")"
# OWN: the needs an agent acts on in Address Merge Request Feedback (ASS-361, exit 4).
OWN='["open-threads", "review-comments", "build-failed", "needs-rebase"]'
# What each dependency waited on needs, by its index: { "<at>": { needs, own, jobs, pipeline, approvals, from } } — from: its review comments'
# authors (ASS-361); own: its needs of OWN, a build-failed with no failed job or bridge to show aside (ASS-482), or one this step
# already sent at this head with nothing acted on since (left, ASS-505); pipeline: its URL; operator (ASS-523): left, and its open
# threads each answered by us last (held-threads) — open-threads not its own either, it waits on the operator (exit 6).
found='{}'
for at in $(jq -r '[.[].at] | unique | .[]' <<< "$waiting"); do
  view="$(jq -c --argjson i "$at" '.[$i]' <<< "$VIEWS")"
  jobs='[]' approvals=0 comments='[]'
  if [[ "$(jq -r --argjson i "$at" '.[$i].key // empty' <<< "$MRS")" && "$view" != null ]]; then
    approvals="$(mr_approvals_left "$command" "$at" "$view")"
    if jq -e 'any(.reasons[]; . == "build-failed")' <<< "$view" >/dev/null; then jobs="$(mr_failed_jobs "$command" "$at" "$view")"; fi
    comments="$(mr_review_comments "$command" "$at" "$project")"
  fi
  found="$(jq -c --arg at "$at" --argjson view "$view" --argjson jobs "$jobs" --arg approvals "$approvals" --argjson comments "$comments" --argjson mrs "$MRS" --argjson own "$OWN" --argjson kept "$kept" "$MR_PIPELINE"'
    ($mrs[$at | tonumber]) as $d
    | ($jobs != [] and $view != null and $view.head != null and $d["checked-head"] == $view.head and $d["feedback-acted"] != true
       and ($d["build-failed-pipeline"] == null or $d["build-failed-pipeline"] == ($view | pipeline_seen))
       and any($kept[]; .id == $d.id and (.needs | index("build-failed")))) as $left
    | ($left and $view["held-threads"] != null) as $operator
    | .[$at] = { jobs: $jobs, pipeline: ($view.pipeline.url // null), approvals: $approvals, from: [$comments[].author] | unique, count: ($comments | length),
        threads: ($view["held-threads"] // []), operator: $operator,
        needs: (if $d.key == null then ["not-created"]
                elif $view == null then []
                else [ (if $view.draft then "draft" else empty end),
                       (if IN($view.pipeline.status // ""; "created", "waiting_for_resource", "preparing", "pending", "running", "scheduled") then "pipeline-running" else empty end),
                       ("build-failed", "open-threads" | select(IN($view.reasons[]))),
                       (if $comments != [] then "review-comments" else empty end),
                       ("needs-rebase" | select(IN($view.reasons[]))),
                       (if $approvals != "0" then "needs-approval" else empty end) ] end) }
    | .[$at].left = $left
    | .[$at].own = [.[$at].needs[] | select(IN($own[])) | select(. != "build-failed" or ($jobs != [] and ($left | not))) | select(. != "open-threads" or ($operator | not))]' <<< "$found")"
done

# Build merges the awaited ones itself (ASS-365) where the project's workflow
# opts in: control sets MERGES_AWAITED=1 when a step of the variation's status
# chain, at any level, says merges-awaited: true (src/control/steps.js). Then,
# with one variation in play — none other but those set aside at Variation
# Selection (is-deleted) — the dependencies waited on are merged early ("merge");
# with more, none is, and the feedback says why ("held": a set-aside one
# would merge the losing variation's work). early is "" without the flag.
early=""
if [[ "${MERGES_AWAITED:-}" == 1 ]]; then
  in_play="$(ticket_field "$command" "$project" "$key" variations | jq '[.[]? | select(.["is-deleted"] | not)] | length')"
  if [[ "$in_play" -le 1 ]]; then early=merge; else early="held:$in_play"; fi
fi

# The feedback: each dependency that needs something, named and said in plain words; the needs that changed it.
FEEDBACK='
  def repo: .repository // "" | rtrimstr(".git") | sub("^[a-z]+://[^/]+/"; "");
  def name: if .key then repo + " " + .key else "MR \(.id) (" + repo + ")" end;
  # Each need of a dependency in plain words, with its failed jobs and the approvals it still needs; none: not merged yet (ASS-365, held).
  def said: . as $f | if .needs == [] then ["is not merged yet"] else [ .needs[] | {
      "not-created": "was never created",
      draft: "is a draft",
      "pipeline-running": "its pipeline is still running",
      "build-failed": (if $f.jobs != [] then "its pipeline failed (" + ($f.jobs | join(", ")) + ")"
          + (if $f.left then "; Address Merge Request Feedback already had a round at this head: a new commit sends it back" else "" end)
        else "its pipeline failed with no failed job or bridge to show" + (if $f.pipeline then " (" + $f.pipeline + ")" else "" end) end),
      "open-threads": "it has unresolved review threads",
      "review-comments": ((if $f.count == 1 then "it has a review comment from " else "it has \($f.count) review comments from " end) + ($f.from | join(", "))),
      "needs-rebase": "it needs a rebase onto its target branch",
      "needs-approval": (if $f.approvals == "unknown" then "it needs approval" elif $f.approvals == "1" then "it needs 1 approval" else "it needs " + $f.approvals + " approvals" end) }[.] ] end;
  def about: (.dep | name) + (if .dep.url then " " + .dep.url else "" end) + ": " + (said | join("; ")) + ". "
    + (.by | join(", ")) + (if (.by | length) > 1 then " depend" else " depends" end) + " on it.";
  ($early | startswith("held:")) as $held
  | ($early | ltrimstr("held:")) as $count
  | [ $waiting | group_by(.at)[] | { at: .[0].at, dep: .[0]["depends-on"], by: map("MR \(.id)") }
    | . + $found[.at | tostring] | select(.needs != [] or $held) ] as $deps
  | [ $deps[] | select(.needs | index("not-created")) | .dep | name ] as $unmade
  | [ $deps[] | select(.own != []) | .dep | name ] as $ours
  | (if $held then " Build does not merge it early: the ticket has \($count) variations in play, until Variation Selection sets all but one aside." else "" end) as $why
  | if $deps == [] then { needs: null, short: "", long: "" } else
      (if $unmade != [] then "Never created: " + ($unmade | join(", ")) + "; back to Generate Solution"
       else "Waiting on " + ([$deps[] | (.dep | name) + ": " + (said | join(", "))] | join("; "))
         + (if $ours != [] then "; sent to Address Merge Request Feedback" elif $early == "merge" then "; Build merges it" else "" end)
         + (if $held then "; not merged early: \($count) variations in play" else "" end) end) as $short
    | ([$deps[] | about] | join(" ")
       + (if $unmade != [] then " A planned merge request Generate Solution never created is not waited on: the ticket goes back to Generate Solution to create it."
          elif $ours != [] then " Build has sent " + ($ours | join(", ")) + " to Address Merge Request Feedback, to act on its review and pipeline; then this step waits again." + $why
          elif $early == "merge" then " Build merges it: Code Review and Security Review at its head commit, then out of draft and set to auto-merge; this step goes on once it has merged."
          else " The tests run once it merges: act on it on the forge, and this step goes on by itself." + $why end)) as $long
    | { needs: [$deps[] | { id: .dep.id, key: .dep.key, needs } + (if .from != [] then { from } else {} end) + (if $early != "" then { early: $early } else {} end)], short: $short, long: $long } end'
feedback="$(jq -nc --argjson found "$found" --argjson waiting "$waiting" --arg early "$early" "$FEEDBACK")"

# A dependency never created (exit 3), else feedback of its own to act on (exit 4), else, merged early, the merge loop (exit 5).
unmade="$(jq -r --argjson found "$found" '[.[] | select($found[.at | tostring].needs | index("not-created"))]
  | if . == [] then empty else "MR \([.[]["depends-on"].id] | unique | join(", MR ")) never created, though MR \([.[].id] | unique | join(", MR ")) in another repository depends on it" end' <<< "$waiting")"
ours="$(jq -r --argjson found "$found" '[.[] | .at as $at | $found[$at | tostring].own as $n
    | select($n != []) | "MR \(.["depends-on"].id) (\(.["depends-on"].key)) has \($n | join(", "))"] | unique
  | if . == [] then empty else join("; ") end' <<< "$waiting")"
# ASS-523: with nothing never created nor its own, a dependency already sent at this head whose threads we answered last
# and whose pipeline failed beyond the review gate waits on the operator (exit 6): its feedback, the ticket's open questions.
operator='null'
if [[ -z "$unmade" && -z "$ours" ]]; then
  operator="$(jq -c --argjson found "$found" --argjson questions "$(open_questions "$project" "$key")" '
    def repo: .repository // "" | rtrimstr(".git") | sub("^[a-z]+://[^/]+/"; "");
    def name: if .key then repo + " " + .key else "MR \(.id) (" + repo + ")" end;
    [group_by(.at)[] | .[0] as $w | $found[$w.at | tostring] as $f | select($f.operator) | $w["depends-on"] + { jobs: $f.jobs, threads: $f.threads }]
    | if . == [] then null else {
        short: ("Operator needed: " + (map(name + " failed " + (.jobs | join(", "))) | join("; ")) + " at this head after a feedback round"),
        long: ("Already sent to Address Merge Request Feedback at this head, another repository'"'"'s merge request of this ticket waits on "
          + (map(name + (if .url then " " + .url else "" end) + ": its pipeline failed (" + (.jobs | join(", ")) + "), beyond the review gate; review thread"
              + (if (.threads | length) > 1 then "s " else " " end) + (.threads | join(", ")) + " answered, awaiting the reviewer") | join("; ")) + ". "
          + ($questions | if . == [] then "" else "Open question" + (if length > 1 then "s" else "" end) + ": " + join(" ") + " " end)
          + "Nothing is left for an agent: act on it on the forge (a new commit, or what its failed jobs need), or answer the question; then choose Resolved."),
        names: (map(name) | join(", ")) } end' <<< "$waiting")"
fi
merging=false
[[ "$early" != merge || -n "$unmade" || -n "$ours" || "$operator" != null ]] || merging=true
# A dependency whose pipeline is still running is not merged early (ASS-523): its result may yet be a failure to act on.
if jq -e 'any(.[]; .needs | index("pipeline-running"))' <<< "$found" >/dev/null; then merging=false; fi

needs="$(jq -c '.needs' <<< "$feedback")"
if [[ "$operator" != null ]]; then record_feedback "$needs" "$(jq -r '.short' <<< "$operator")" "$(jq -r '.long' <<< "$operator")"
else record_feedback "$needs" "$(jq -r '.short' <<< "$feedback")" "$(jq -r '.long' <<< "$feedback")"; fi
# The merge loop's set (ASS-365): every merge request waited on, its planned id, for {merge-request-ids}.
jq -c --argjson found "$found" --argjson merging "$merging" --argjson operator "$operator" '{ waiting: map(del(.at) + { needs: $found[.at | tostring].needs }) }
  + (if $merging then { "merge-request-ids": ([.[]["depends-on"].id] | unique) } else {} end)
  + (if $operator == null then {} else { "operator-needed": true, "ai-feedback-short": $operator.short, "ai-feedback-long": $operator.long } end)' <<< "$waiting"

# A dependency never created: back to Generate Solution, told which in its execution plan.
if [[ -n "$unmade" ]]; then
  plan_note "$project" "$key" "$variation" "$unmade: back to Generate Solution to build it and record it (merge-request:create)."
  exit 3
fi

# Feedback of its own to act on (ASS-361): to Address Merge Request Feedback, told which in its execution plan.
if [[ -n "$ours" ]]; then
  # The round's start (ASS-505, as merge-request:check): each Open one's head its checked-head, feedback-acted cleared;
  # a failed one's pipeline its build-failed-pipeline (MR_PIPELINE), so another failed pipeline at that head, one the
  # round never saw (a retry's, say), is not "left" but sent once more.
  while IFS=$'\t' read -r i fields; do
    set_merge_request "$command" "$project" "$key" "$variation" "$i" "$fields"
  done < <(jq -r --argjson views "$VIEWS" "$MR_PIPELINE"'
    range(length) as $i | .[$i] as $m | $views[$i] as $v
    | ($v != null and any($v.reasons[]?; . == "build-failed")) as $red
    | select($m.status == "Open" and $v != null and $v.head != null
        and ($m["checked-head"] != $v.head or $m["feedback-acted"] != null or ($red and $m["build-failed-pipeline"] != ($v | pipeline_seen))))
    | [$i, ({ "checked-head": $v.head, "feedback-acted": null } + (if $red then { "build-failed-pipeline": ($v | pipeline_seen) } else {} end) | tojson)] | @tsv' <<< "$MRS")
  plan_note "$project" "$key" "$variation" "$ours, and another repository's merge request of this ticket waits on it: to Address Merge Request Feedback to act on it (merge-request:view lists its threads, comments and failed jobs)."
  exit 4
fi

# Waits on the operator (ASS-523): to Blocked for Human (Operator Needed), told which in its execution plan.
if [[ "$operator" != null ]]; then
  plan_note "$project" "$key" "$variation" "$(jq -r '.names' <<< "$operator") failed beyond the review gate at a head Address Merge Request Feedback already had, its threads answered by us: waits on the operator (Operator Needed), not another round."
  exit 6
fi

# Merged early (ASS-365): to the merge loop, told which in its execution plan.
if [[ "$merging" == true ]]; then
  plan_note "$project" "$key" "$variation" "$(jq -r '[.[] | "MR \(.["depends-on"].id) (\(.["depends-on"].key))"] | unique | join(", ")' <<< "$waiting"), which another repository's merge request of this ticket waits on: to the merge loop (merges-awaited) — Code Review and Security Review at its head commit, out of draft, auto-merge."
  exit 5
fi
exit 2
