#!/usr/bin/env bash
# Description: Whether a failure Blocked attributed to a project's code is on its latest master, from its master CI — project:check-on-master <project> <repository-url|-> <job|-> [<run-id>].
set -euo pipefail

# The operator's decision box (ASS-163, 2026-10-27), made deterministic: a
# project bug is raised only for a failure on the latest master — never for
# one seen only in our VM or on a branch. grouped-blocked runs it when
# Classify puts a block's cause in the project's own code, with the failing
# check Troubleshoot named: the repository's forge url and its CI job.
# The repository's master — the work-space branch project.json gives it,
# master when it lists none — is asked read-only, through the forge's CLI as
# control asks it (src/control/reverts.js): `glab api` on any https host but
# github.com (--hostname), `gh api` there. Of the latest 20 finished master
# pipelines (GitHub: completed workflow runs), the newest that ran the job is
# read, its retried attempts aside:
# - failed there (GitLab failed, GitHub failure): present, exit 0 — a bug
#   may be raised in the project's ticket system, this the evidence;
# - passed (success): absent, exit 3 — our environment or access, not the
#   project's code: nothing raised; the ticket's plan grows to fix it;
# - anything else (no pipeline ran the job, canceled, skipped, timed out),
#   nothing named, a url on no forge, or the forge not answering: unknown,
#   exit 4 — not proven, so no bug either; { ai-feedback-short,
#   ai-feedback-long } added for Blocked for Human, telling the operator what
#   to check (Have AI Try Again repeats the check). (ASS-492) With no
#   repository or no job named there is nothing to check, so the feedback
#   prints no blank placeholders ("job - on -'s master"): it says
#   Troubleshoot named no failing check and gives, from the Blocked run
#   <run-id> (optional; its structured-output in assignments.json),
#   Troubleshoot's summary and root cause, Classify's reasoning and any
#   missing change it named.
# A block Classify put in the ticket's own branch (the run's own-branch:
# true, <run-id> given) is never a master bug: a failure the ticket's own
# change causes is not expected on master. Nothing is asked: not-checked,
# exit 5, grouped-blocked going to the own-branch fix; its { ai-feedback-short,
# ai-feedback-long } are for Blocked for Human when that fix cannot show it.
# The job's result is the evidence; the assertion inside it is not matched.
# A rerun on a fresh checkout of origin/master (AC1's fallback) is not made
# here: it needs the ticket's VM and the project's test environment.
# On the harness project a project issue is the harness's own backlog (as
# facts.js fixTicketIn has it): nothing checked, exit 2, raised as before.
# Prints { on-master: present|absent|unknown|not-checked, master-evidence }.
# Fails (1) on a bad project or usage.
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
source "$here/../sprint.bash"
source "$here/../harness-project.bash"

command=project:check-on-master
[[ $# -eq 3 || $# -eq 4 ]] || { echo "usage: $command <project> <repository-url|-> <job|-> [<run-id>]" >&2; exit 1; }
[[ "$1" =~ ^[A-Za-z0-9_-]+$ && -f "$projects/$1/project.json" ]] || { echo "$command: invalid project '$1'" >&2; exit 1; }
project="$1" url="${2%/}" job="$3" run_id="${4:-}"
url="${url%.git}"
said() { jq -nc --arg o "$1" --arg e "$2" '{ "on-master": $o, "master-evidence": $e }'; }

if is_harness_project "$project"; then
  said not-checked "$project is the harness project: its project issues are the harness's own backlog, raised without a master check"; exit 2
fi

unknown() {
  jq -nc --arg e "$1" --arg u "${url:--}" --arg j "${job:--}" '{ "on-master": "unknown", "master-evidence": $e,
    "ai-feedback-short": "Not proven on master: no project bug raised",
    "ai-feedback-long": "Blocked put the failure in the project'"'"'s code, but the latest master could not show it: \($e). Only a failure on the latest master is raised as a project bug. Check job \($j) on \($u)'"'"'s master: failing there, raise the bug in the project'"'"'s ticket system and have the ticket wait on it; passing, the cause is our environment or access: fix that, then mark the ticket Resolved (or Have AI Try Again to repeat the check)." }'
  echo "$command: $1" >&2; exit 4
}
# run_output — the Blocked run <run-id>'s structured-output (assignments.json); {} with no run, or none found.
run_output() {
  local found='{}'
  if [[ -n "$run_id" && "$run_id" != - ]]; then
    found="$(jq -c --arg id "$run_id" 'first(.["transient-state-engines"] // [] | .[] | select(.id == $id) | .["structured-output"] // {}) // {}' \
      "${ASSIGNMENTS_FILE:-$here/../../../data/assignments.json}" 2>/dev/null)" || found='{}'
    [[ -n "$found" ]] || found='{}'
  fi
  printf '%s' "$found"
}
# nothing_named — (ASS-492) unknown with nothing to check: the run's own finding said instead of blank placeholders.
nothing_named() {
  local e="Troubleshoot named no failing repository and CI job to check" found
  found="$(run_output)"
  jq -nc --arg e "$e" --argjson f "$found" 'def said($x): ($x // "") | if type == "string" then gsub("^\\s+|\\s+$"; "") else tostring end;
    { "on-master": "unknown", "master-evidence": $e,
      "ai-feedback-short": "Not proven on master: Troubleshoot named no failing check",
      "ai-feedback-long": ([
        "Blocked put the cause in the project'"'"'s code, but Troubleshoot named no failing check (no repository and CI job), so the latest master was not checked and no project bug was raised.",
        (if said($f.summary) != "" then "Summary: \(said($f.summary))" else empty end),
        (if said($f["root-cause"]) != "" then "Root cause: \(said($f["root-cause"]))" else empty end),
        (if said($f.reasoning) != "" then "Classify: \(said($f.reasoning))" else empty end),
        (if said($f["missing-change"]) != "" then "Missing change: \(said($f["missing-change"]))\(if said($f["missing-change-repository"]) != "" then " in \(said($f["missing-change-repository"]))" else "" end)" else empty end),
        "Decide where the fix goes: a change this ticket still needs, plan it (ticket:add-merge-request) and move the ticket back to Build; a bug on the project'"'"'s master, raise it and have the ticket wait on it; our environment or access, fix that and mark the ticket Resolved (or Have AI Try Again to repeat Blocked)."
      ] | join("\n")) }'
  echo "$command: $e" >&2; exit 4
}
[[ -n "$url" && "$url" != - && -n "$job" && "$job" != - ]] || nothing_named

# The repository Troubleshoot named is its own text — a guess at the forge url from the checkout's folder name can
# carry the wrong group (gitlab.com/acme/acme-ingest for gitlab.com/acme-group/acme-ingest: 404 Project Not Found).
# The forge path is never taken from it when project.json lists the repository: it is mapped to the configured
# repository's url — the same url (any case, .git, scheme or git@host: form), else the one repository whose last
# path segment is the named one's (several: the one whose path ends with the named path) — and that url, with its
# full namespace (nested subgroups too), is the one asked. A repository project.json does not list is asked as named.
url="$(jq -r --arg u "$url" '
  def norm: ascii_downcase | sub("\\.git$"; "") | sub("/+$"; "") | sub("^[a-z+]+://"; "") | sub("^[^@/]+@"; "") | sub("^(?<h>[^/:]+):(?=[^0-9])"; "\(.h)/");
  def base: split("/") | last;
  ($u | norm) as $n
  | [.repositories[]? | .url // empty | select(type == "string" and . != "")] as $urls
  | (first($urls[] | select(norm == $n))
     // ([$urls[] | select((norm | base) == ($n | base))] as $same
         | if ($same | length) == 1 then $same[0]
           else ([$same[] | select(norm | endswith("/" + ($n | sub("^[^/]+/"; ""))))] | if length == 1 then .[0] else empty end) end)
     // $u)
  | sub("\\.git$"; "") | sub("/+$"; "")' "$projects/$project/project.json")"

# Classify put the cause in the ticket's own branch (the run's own-branch: true): a failure its own change causes is
# never expected on master, so master is not asked and no project bug is raised — exit 5, which grouped-blocked sends
# to the own-branch fix (Check for an Own-Branch Fix Before the Operator). Its feedback reaches the operator only when
# that fix cannot show the failing file to be the ticket's own.
found="$(run_output)"
if [[ "$(jq -r '.["own-branch"] == true' <<< "$found")" == true ]]; then
  jq -nc --arg u "$url" --arg j "$job" --argjson f "$found" 'def said($x): ($x // "") | if type == "string" then gsub("^\\s+|\\s+$"; "") else tostring end;
    { "on-master": "not-checked",
      "master-evidence": "Classify put the cause in this ticket'"'"'s own branch: a failure its own change causes is not expected on master, so it was not checked",
      "ai-feedback-short": "Own-branch failure not shown: no project bug raised",
      "ai-feedback-long": ([
        "Blocked put the failure in this ticket'"'"'s own branch, so the latest master was not checked and no project bug was raised, but the own-branch fix could not show \(if said($f["failing-file"]) != "" then said($f["failing-file"]) else "the failing file" end) to be one this ticket'"'"'s branch or merge requests in \($u) add or change.",
        (if said($f.summary) != "" then "Summary: \(said($f.summary))" else empty end),
        (if said($f["root-cause"]) != "" then "Root cause: \(said($f["root-cause"]))" else empty end),
        (if said($f.reasoning) != "" then "Classify: \(said($f.reasoning))" else empty end),
        "Check job \($j) on this ticket'"'"'s merge request in \($u): its own change failing, move the ticket back to fix it (Build, or Release'"'"'s Address Merge Request Feedback); a bug on the project'"'"'s master, raise it and have the ticket wait on it; our environment or access, fix that and mark the ticket Resolved (or Have AI Try Again to repeat Blocked)."
      ] | join("\n")) }'
  echo "$command: not checked: Classify put the cause in the ticket's own branch, never a master bug (job $job on $url)" >&2; exit 5
fi

branch="$(jq -r --arg u "$url" 'def norm: ascii_downcase | sub("\\.git$"; "") | sub("/$"; "");
  first(.repositories[]? | select((.url // "" | norm) == ($u | norm)) | .["work-space"].branch // empty) // "master"' "$projects/$project/project.json")"

err="$(mktemp)" why="$(mktemp)"; trap 'rm -f "$err" "$why"' EXIT
# ask <tool> <args…> — the forge's JSON answer; fails, its complaint in $why, when it gives none.
ask() {
  local out
  out="$("$@" 2>"$err")" && jq -e . <<< "$out" >/dev/null 2>&1 && { printf '%s' "$out"; return 0; }
  echo "could not ask $1: $(cat "$err" - <<< "${out:-}" | grep -m 1 . || echo 'no answer')" > "$why"; return 1
}

# pipelines: one "<id>\t<sha>\t<url>" line each, newest first; jobs_of <id>: [{ name, result, url }].
case "$url" in
  https://github.com/*)
    path="${url#https://github.com/}"
    pipelines="$(ask gh api "repos/$path/actions/runs?branch=$branch&status=completed&per_page=20" | jq -r '.workflow_runs[]? | [.id, .head_sha, .html_url] | @tsv')" || unknown "$(cat "$why")"
    jobs_of() { ask gh api "repos/$path/actions/runs/$1/jobs?per_page=100" | jq -c '[.jobs[]? | { name, result: .conclusion, url: .html_url }]'; } ;;
  https://*)
    rest="${url#https://}" host="${rest%%/*}" path="${rest#*/}"
    id="$(jq -rn --arg p "$path" '$p | @uri')"
    pipelines="$(ask glab api "projects/$id/pipelines?ref=$branch&scope=finished&per_page=20" --hostname "$host" | jq -r '.[]? | [.id, .sha, .web_url] | @tsv')" || unknown "$(cat "$why")"
    jobs_of() { ask glab api "projects/$id/pipelines/$1/jobs?per_page=100" --hostname "$host" | jq -c '[.[]? | { name, result: .status, url: .web_url }]'; } ;;
  *) unknown "$url is not an https url on GitHub or GitLab" ;;
esac

while IFS=$'\t' read -r pipeline sha at; do
  [[ -n "$pipeline" ]] || continue
  found="$(jobs_of "$pipeline")" || unknown "$(cat "$why")"
  found="$(jq -c --arg j "$job" 'first(.[] | select(.name == $j)) // empty' <<< "$found")"
  [[ -n "$found" ]] || continue
  result="$(jq -r '.result // "none"' <<< "$found")"
  evidence="$url $branch: job $job $result — $(jq -r '.url // "-"' <<< "$found"), pipeline $at at $sha"
  case "$result" in
    failed|failure) said present "$evidence"; exit 0 ;;
    success) said absent "$evidence"; exit 3 ;;
    *) unknown "$evidence" ;;
  esac
done <<< "$pipelines"
unknown "no finished $branch pipeline of the last 20 ran job $job on $url"
