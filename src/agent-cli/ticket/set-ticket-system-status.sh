#!/usr/bin/env bash
# Description: Set a ticket's status in its ticket system — ticket:set-ticket-system-status <project> <ticket-key> <status> [--dry-run].
set -euo pipefail

# Writes ticket-system-status on the whole ticket in the project's active
# sprint (see sprint.bash), with when it was set (ticket-system-status-at, UTC
# to the second: ticket:sync keeps a status set after its list was read,
# ASS-128), then: an off-board ticket (its key carries the
# project's off-board key prefix, see ticket-system.bash) has its file's status
# set with `off-board.sh ticket:update-status`; else, for a Jira project,
# the issue is transitioned with `acli jira workitem transition --key <KEY>
# --status <status> --yes --json` (ticket-system.bash jira_transition), checked
# and retried: acli exits 0 on a transition it could not make, which once left
# the sprint saying a status the ticket never had. With --dry-run nothing is
# written or run: what would be is printed. Fails, writing nothing, when the
# ticket is missing from the sprint.
#
# The stamp is taken again once the ticket system has the status: a Jira
# transition can take most of a minute, and a downloader list read while it
# ran (fetched-at after the first stamp, its issue read before the
# transition landed) holds the old status, which ticket:sync would otherwise
# take back over the new one.
#
# A Jira transition that never took (exit 2, why on stderr) puts the ticket's
# status and stamp back as they were — the sprint mirrors what the ticket
# system says — and records the attempt as ticket-system-status-failed {
# status, at, error }, which a later set of that same status that takes
# clears (another status set does not: Blocked's On Hold, set as the QA group
# ends there, leaves it for ticket:qa-feedback to read); the QA group's
# Confirm QA's Status (ticket:refresh-ticket-system-status) tries it again.
here="$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")"
source "$here/../sprint.bash"
source "$here/../ticket-system.bash"

command=ticket:set-ticket-system-status
usage() { echo "usage: $command <project> <ticket-key> <status> [--dry-run]" >&2; exit 1; }
[[ $# -eq 3 || ( $# -eq 4 && "$4" == --dry-run ) ]] || usage
project="$1" key="$(tr '[:lower:]' '[:upper:]' <<< "$2")" status="$3"
system="$(ticket_system "$command" "$project")"
prefix="$(off_board_prefix "$command" "$project")"
# An off-board ticket (the project's off-board key prefix) lives in the harness: its file takes the status, Jira is never asked.
off_board=0; [[ -n "$prefix" && "$key" == "$prefix-"* ]] && off_board=1

if [[ $# -eq 4 ]]; then
  echo "$command: would set ticket-system-status of $key to \"$status\" in $project's active sprint"
  if [[ $off_board -eq 1 ]]; then echo "$command: would run: off-board.sh ticket:update-status $project $key \"$status\""
  elif [[ "$system" == jira ]]; then echo "$command: would run: acli jira workitem transition --key $key --status \"$status\" --yes --json"; fi
  exit 0
fi

file="$(sprint_file "$command" "$project")"
before="$(jq -c --arg key "$key" 'first((.features, .bugs, .spikes) // [] | .[] | select(.key | ascii_downcase == ($key | ascii_downcase))) | { status: .["ticket-system-status"], at: .["ticket-system-status-at"] }' "$file" 2>/dev/null || echo null)"
update_whole_ticket "$command" "$project" "$key" --arg status "$status" '.["ticket-system-status"] = $status | .["ticket-system-status-at"] = $at'
if [[ $off_board -eq 1 ]]; then
  off_board_run "$command" ticket:update-status "$project" "$key" "$status" >/dev/null
elif [[ "$system" == jira ]]; then
  if ! why="$(jira_transition "$command" "$key" "$status")"; then
    # Put back what the sprint said, unless something else has set the status since; the failure kept.
    update_whole_ticket "$command" "$project" "$key" --arg status "$status" --argjson before "$before" --arg why "$why" '
      (if .["ticket-system-status"] == $status and $before != null then
        .["ticket-system-status"] = $before.status | if $before.at == null then del(.["ticket-system-status-at"]) else .["ticket-system-status-at"] = $before.at end
      else . end)
      | .["ticket-system-status-failed"] = { status: $status, at: $at, error: $why }'
    echo "$command: $key could not be moved to \"$status\" in Jira: $why" >&2
    exit 2
  fi
fi
# Stamped again now the ticket system has it (a list read during the transition is older), an earlier failure to set it cleared.
update_whole_ticket "$command" "$project" "$key" --arg status "$status" \
  '(if .["ticket-system-status"] == $status then .["ticket-system-status-at"] = $at else . end)
   | if .["ticket-system-status-failed"].status? == $status then del(.["ticket-system-status-failed"]) else . end'
