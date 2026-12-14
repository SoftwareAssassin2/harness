#!/usr/bin/env bash
# Description: Confirm a ticket's status from its ticket system before acting on the sprint's copy, and correct the copy — ticket:refresh-ticket-system-status <project> <ticket-key> <variation> <expected-status…>.
set -euo pipefail

# The QA group's Confirm QA's Status (grouped-qa's confirm-qa-status), run
# when QA Testing sees the ticket off In Testing (<expected-status>), before
# the ticket is sent to Blocked as QA's move. The sprint's ticket-system-status
# is only a copy, and two things have made it say a status QA never set:
#   - a downloader list read before the harness's own move to In Testing
#     landed, synced after it, put the older status back;
#   - the harness's move to In Testing never took in Jira (acli exits 0 on a
#     transition it cannot make), and QA Testing read the status before it
#     as QA's.
# So, for a Jira ticket (not an off-board one):
#   1. Its status is read live from Jira (jira_status). One the sprint does
#      not say is written there (with ticket-system-status-at now: a list
#      read before this is older).
#   2. <expected-status> after all, or a status given after --or (QA passed
#      it: In Acceptance, which QA Testing waits on until Done): exit 3 (back to
#      waiting).
#   3. Else, when the harness's own set of <expected-status> was refused since
#      the variation entered its current step (ticket-system-status-failed,
#      ticket:set-ticket-system-status, at or after that move): it is tried
#      again — taken now, exit 3; refused again, exit 5 (the harness's
#      failure, not QA's: ticket:qa-feedback says so, for the operator).
#   4. Else exit 0: QA's move, confirmed.
# Prints { status, expected, mirrored (the sprint's before), corrected,
# retried, set-failed?, error? }. An off-board ticket, or a project with no
# Jira, has no copy to doubt: the sprint's status is read as it is. Exits 1 on
# bad arguments, an unknown ticket, or a status Jira would not give (the QA
# step then goes on as before: to Blocked).
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
source "$here/../sprint.bash"
source "$here/../ticket-system.bash"

command=ticket:refresh-ticket-system-status
# The status may come as several words (an engine's command is split on spaces: `… {variation} In Testing`).
# More statuses the step also waits on follow, each after --or (`In Testing --or In Acceptance`: QA Testing's
# qa-passed-statuses, a status QA sets on passing the ticket before Done): the ticket at one of them is not
# moved either (exit 3), and nothing is retried; only the first, <expected-status>, is ever set by the harness.
[[ $# -ge 4 && -n "$4" && "$4" != --or ]] || { echo "usage: $command <project> <ticket-key> <variation> <expected-status…> [--or <status…>]…" >&2; exit 1; }
project="$1" key="$(tr '[:lower:]' '[:upper:]' <<< "$2")" variation="$3"
waits=() word=""
for arg in "${@:4}"; do
  if [[ "$arg" == --or ]]; then [[ -z "$word" ]] || waits+=("$word"); word=""; else word="${word:+$word }$arg"; fi
done
[[ -z "$word" ]] || waits+=("$word")
expected="${waits[0]}"
# waits_on <status> — it is one of the statuses the step waits on.
waits_on() { local w; for w in "${waits[@]}"; do [[ "$1" != "$w" ]] || return 0; done; return 1; }
file="$(sprint_file "$command" "$project")"
ticket="$(jq -c --arg key "$key" 'first((.features, .bugs, .spikes) // [] | .[] | select(.key | ascii_downcase == ($key | ascii_downcase))) // null' "$file")"
[[ "$ticket" != null ]] || { echo "$command: no $key in $project's active sprint" >&2; exit 1; }
mirrored="$(jq -r '.["ticket-system-status"] // ""' <<< "$ticket")"
prefix="$(off_board_prefix "$command" "$project")"

# say <status> <corrected> <retried> — the verdict; exit 3 when it is a status the step waits on (the expected one, or one after --or), else 0.
say() {
  jq -nc --arg status "$1" --arg expected "$expected" --arg mirrored "$mirrored" --argjson corrected "$2" --argjson retried "$3" \
    '{ status: (if $status == "" then null else $status end), expected: $expected, mirrored: (if $mirrored == "" then null else $mirrored end), corrected: $corrected, retried: $retried }'
  if waits_on "$1"; then exit 3; fi
  exit 0
}

if [[ "$(ticket_system "$command" "$project")" != jira || ( -n "$prefix" && "$key" == "$prefix-"* ) ]]; then
  say "$mirrored" false false
fi

# 1. Its status now, from Jira; the sprint's copy corrected.
live="$(jira_status "$command" "$key")" || { echo "$command: $key: its status could not be read from Jira; the sprint's (${mirrored:-none}) stands" >&2; exit 1; }
corrected=false
if [[ "$live" != "$mirrored" ]]; then
  update_whole_ticket "$command" "$project" "$key" --arg status "$live" '.["ticket-system-status"] = $status | .["ticket-system-status-at"] = $at'
  corrected=true
  echo "$command: $key: the sprint said \"${mirrored:-none}\", Jira says \"$live\"; corrected" >&2
fi
# 2. As expected, or a status the step also waits on (--or): not moved.
! waits_on "$live" || say "$live" "$corrected" false

# 3. The harness's own set of the expected status, refused since the variation entered its step: tried again.
entered="$(jq -r --arg name "$variation" '(.variations // [] | map(select(.name == $name and (.["is-deleted"] | not))) | first) as $v
  | [$v["state-changes"] // [] | .[] | select(.["sub-state-change"] == null and .["to-state"] == $v["harness-status"].state and .["from-state"] != .["to-state"])] | last | .timestamp // ""' <<< "$ticket")"
failed="$(jq -r --arg expected "$expected" --arg entered "$entered" '.["ticket-system-status-failed"] // null
  | if . != null and .status == $expected and (.at // "") >= $entered then "yes" else "" end' <<< "$ticket")"
if [[ -n "$failed" ]]; then
  err="$(mktemp)"
  if "$here/set-ticket-system-status.sh" "$project" "$key" "$expected" >/dev/null 2>"$err"; then
    rm -f "$err"
    echo "$command: $key: the harness's move to \"$expected\" had not taken; made now" >&2
    live="$expected"
    say "$live" true true
  fi
  why="$(tail -n 1 "$err" | cut -c 1-300)"
  rm -f "$err"
  echo "$command: $key: the harness could not move the ticket to \"$expected\" in Jira: $why" >&2
  jq -nc --arg status "$live" --arg expected "$expected" --arg mirrored "$mirrored" --argjson corrected "$corrected" --arg why "$why" \
    '{ status: $status, expected: $expected, mirrored: (if $mirrored == "" then null else $mirrored end), corrected: $corrected, retried: true,
       "set-failed": true, error: "the harness could not move the ticket to \($expected): \($why)" }'
  exit 5
fi
# 4. QA's move.
say "$live" "$corrected" false
