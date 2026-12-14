#!/usr/bin/env bash
# Description: Generate Solution's no-op send-back guard: the ticket's merge requests' heads (and its recorded tests' and steps to test's hashes) recorded when a failing step sends it back, and compared once it has finished — merge-request:solution-heads <project> <ticket-key> <variation> record|compare <run-id>.
set -euo pipefail

# grouped-build sends Generate Solution back from Check Numbered Files,
# Automated Testing, CI Checks, Code Review and Security Review through Note
# the Send-Back (record) and checks it after through Check the Solution
# Changed (compare), both in the grouped-build run <run-id> ({run}).
#
# Before, a send-back carried no cause: the agent found every planned merge
# request pushed and recorded, logged "No code change" in seconds, and the
# ticket went round again until a max-visits cap sent it to Blocked
# (a failing CI check, open review findings). As merge-request:feedback-round tells a feedback
# round that changed nothing (ASS-388), this tells a send-back that changed
# nothing — and sends it to Blocked at once, with the failure, rather than
# round the loop again.
#
# Each merge request of the variation's plan is { ref (planned id, else
# repository and key), id, key, status, head }: head its head commit from its
# forge (mr_head) when it is Open with a key, else null.
#
# A send-back is not always fixed in a merge request: a failing Automated
# Testing whose recorded run commands were wrong (a bad path filter in
# automated-tests-<variation>.json) is fixed by recording that list again
# (automated-tests:record), with nothing pushed. So the harness-owned work
# files Generate Solution may change to fix a send-back (SOLUTION_FILES: the
# variation's automated-tests-<variation>.json, its recorded tests and their
# run commands, and steps-to-test-<variation>.md) are hashed beside the heads
# ("files": { <name>: sha-256 of its bytes, null when there is none }); one
# changed, created or removed since the record is a change, as a head moved
# is. Its change log (written every round, "no code change" too) is not one.
#
#   record   — the run's sender (the from-state of its latest change into
#              note-send-back), every head now and those files' hashes,
#              written whole to the work folder's
#              solution-heads-<variation>.json (WORK_MANAGED):
#              { run, at, "sent-back-by", heads, files } — heads null when a forge
#              read failed or the variation has no merge request (the
#              compare then assumes a change). Prints it; exits 0 even so,
#              so a send-back is never held for the forge.
#   compare  — whether Generate Solution changed anything since: printed as
#              { changed, "sent-back", "sent-back-by", why? }.
#              changed is false only when the run's latest entry into
#              generate-solution came from note-send-back, that entry's
#              record is there (this run, written at or after the entry into
#              note-send-back, heads not null) and every merge request is as
#              recorded: same status, same head (none pushed, none created
#              or opened) and every one of SOLUTION_FILES hashes as recorded
#              (a record without files, written before they were, compares
#              the heads alone; one changed prints "files-changed"). Then it
#              also prints "ai-feedback-short" and
#              "ai-feedback-long" — the failure it was sent back with, from
#              the sending step's work file (sent-back.js, control's
#              sent-back.js failureOf) — which the step records
#              (record-script-output) for its parent step to make the
#              variation's feedback once the run ends at Blocked, and
#              appends that to change-log-<variation>.md for Blocked's
#              Troubleshoot. A first entry (from generate-automated-tests),
#              any other entry, or no usable record: changed true.
#              Exits 0 when it ran; 1 when a forge read failed, which the
#              engine reads as a change.
#
# Usage errors exit 1. ASSIGNMENTS_FILE and PROJECTS_DIR override the paths, used by tests.
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
source "$here/../merge-requests.bash"
source "$here/../work.bash"

USAGE="merge-request:solution-heads <project> <ticket-key> <variation> record|compare <run-id>"
[[ $# -eq 5 && ( "$4" == record || "$4" == compare ) && -n "$5" ]] || { echo "usage: $USAGE" >&2; exit 1; }
command=merge-request:solution-heads project="$1" key="$(upper "$2")" variation="$3" mode="$4" run="$5"
assignments="${ASSIGNMENTS_FILE:-$here/../../../data/assignments.json}"
NOTE=note-send-back SOLVE=generate-solution
file="$(work_path "$command" "$project" "$key" "$variation" "solution-heads-$variation.json")" || exit 1
SOLUTION_FILES=("automated-tests-$variation.json" "steps-to-test-$variation.md")

# hashes — { <name>: sha-256 of the work file, null when it is not there } for each of SOLUTION_FILES.
hashes() {
  local out='{}' name path sum
  for name in "${SOLUTION_FILES[@]}"; do
    path="$(dirname "$file")/$name" sum=null
    if [[ -f "$path" ]]; then
      sum="$( { shasum -a 256 < "$path" 2> /dev/null || sha256sum < "$path"; } | cut -d' ' -f1)"
      sum="$(jq -cn --arg s "$sum" '$s')"
    fi
    out="$(jq -c --arg n "$name" --argjson s "$sum" '. + { ($n): $s }' <<< "$out")"
  done
  printf '%s\n' "$out"
}

# latest_into <state> — the from-state ("-" for none) and timestamp of the run's latest change into <state>
# from another state, tab-separated; nothing when there is none (or no such run).
latest_into() {
  jq -r --arg id "$run" --arg to "$1" '
    (first(.["transient-state-engines"] // [] | .[] | select(.id == $id)) // {})
    | [.["state-changes"] // [] | .[] | select(.["sub-state-change"] == null and .["to-state"] == $to and .["from-state"] != $to)]
    | last // empty | [(.["from-state"] // "-"), (.timestamp // "")] | @tsv' "$assignments" 2> /dev/null || true
}

# heads — the plan's merge requests as above, a JSON array; fails when the variation has none or a forge read fails.
heads() {
  load_merge_requests "$command" "$project" "$key" "$variation" || return 1
  local out='[]' i head
  for i in $(jq -r 'keys[]' <<< "$MRS"); do
    head=null
    if jq -e --argjson i "$i" '.[$i] | .status == "Open" and .key != null' <<< "$MRS" > /dev/null; then
      head="$(mr_head "$command" "$i")" || return 1
      head="$(jq -cn --arg h "$head" '$h')"
    fi
    out="$(jq -c --argjson i "$i" --argjson h "$head" --argjson mrs "$MRS" \
      '. + [$mrs[$i] | { ref: (if .id != null then "id \(.id)" else "\(.repository // "") \(.key // "")" end), id, key, status, head: $h }]' <<< "$out")"
  done
  printf '%s\n' "$out"
}

now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"

if [[ "$mode" == record ]]; then
  IFS=$'\t' read -r by _ < <(latest_into "$NOTE") || true
  if found="$(heads)"; then :; else found=null; fi
  record="$(jq -cn --arg run "$run" --arg at "$now" --arg by "${by:--}" --argjson heads "$found" --argjson files "$(hashes)" \
    '{ run: $run, at: $at, "sent-back-by": (if $by == "-" then null else $by end), heads: $heads, files: $files }')"
  if lock_on 9 "$file.lock" "$command" "${JSON_LOCK_TIMEOUT:-30}" && printf '%s\n' "$record" | replace_file "$file"; then :; else echo "$command: could not write $file" >&2; fi
  exec 9>&-
  printf '%s\n' "$record"
  exit 0
fi

# compare
IFS=$'\t' read -r from _ < <(latest_into "$SOLVE") || true
if [[ "${from:--}" != "$NOTE" ]]; then
  jq -cn --arg from "${from:--}" '{ changed: true, "sent-back": false, why: "Generate Solution was not entered through a send-back (from \($from))" }'
  exit 0
fi
IFS=$'\t' read -r _ noted < <(latest_into "$NOTE") || true
recorded="$(jq -c . "$file" 2> /dev/null)" || recorded=null
by="$(jq -r '.["sent-back-by"] // "-"' <<< "${recorded:-null}" 2> /dev/null)" || by=-
if ! jq -e --arg run "$run" --arg noted "${noted:-}" '. != null and .run == $run and (.heads | type) == "array" and (.at // "") >= $noted' <<< "${recorded:-null}" > /dev/null 2>&1; then
  jq -cn --arg by "$by" '{ changed: true, "sent-back": true, "sent-back-by": $by, why: "no heads recorded at the send-back: a change is assumed" }'
  exit 0
fi
current="$(heads)" || { echo "$command: $key $variation: could not read its merge requests' heads; counted as a change" >&2; exit 1; }
same="$(jq -n --argjson was "$(jq -c '.heads' <<< "$recorded")" --argjson now "$current" \
  'def norm: map({ ref, status, head }) | sort_by(.ref); ($was | norm) == ($now | norm)')"
if [[ "$same" != true ]]; then
  jq -cn --arg by "$by" '{ changed: true, "sent-back": true, "sent-back-by": $by }'
  exit 0
fi
# No head moved: a work file the send-back may be fixed in (SOLUTION_FILES) changed is still a change.
edited="$(jq -c --argjson now "$(hashes)" '(.files // null) as $was | if ($was | type) != "object" then [] else [$now | keys[] | select($was[.] != $now[.])] end' <<< "$recorded")"
if [[ "$edited" != "[]" ]]; then
  jq -cn --arg by "$by" --argjson files "$edited" \
    '{ changed: true, "sent-back": true, "sent-back-by": $by, "files-changed": $files, why: "no merge request head moved, but \($files | join(", ")) changed" }'
  exit 0
fi

found="$(node "$here/sent-back.js" "$(dirname "$file")" "$variation" "$by" 2> /dev/null)" || found=null
name="$(jq -r --arg by "$by" '.name // $by' <<< "${found:-null}" 2> /dev/null)" || name="$by"
failure="$(jq -r '.failure // empty' <<< "${found:-null}" 2> /dev/null)" || failure=""
short="Generate Solution changed nothing after $name sent it back"
long="$short: no merge request's head moved, none was created, and its recorded tests and steps to test are as they were (merge-request:solution-heads), so the ticket goes to Blocked rather than round the loop again. The failure $name ($by) sent it back with — this ticket's code to fix, or shown not to be:"$'\n'"${failure:-see the step's latest notes in the ticket's work folder}"
printf '## %s — Check the Solution Changed: no change after a send-back\n\n%s\n' "$now" "$long" \
  | "$here/../../../agent.sh" work:append "$project" "$key" "$variation" change-log.md > /dev/null 2>&1 \
  || echo "$command: $key $variation: could not append to change-log-$variation.md" >&2
echo "$command: $key $variation: $short" >&2
jq -cn --arg by "$by" --arg short "$short" --arg long "$long" \
  '{ changed: false, "sent-back": true, "sent-back-by": $by, "ai-feedback-short": $short, "ai-feedback-long": $long }'
