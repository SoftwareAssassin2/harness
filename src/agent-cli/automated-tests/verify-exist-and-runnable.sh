#!/usr/bin/env bash
# Description: Check the ticket's automated tests exist and the runner finds them (they may fail) — automated-tests:verify-exist-and-runnable <project> <ticket-key> <variation>.
set -euo pipefail

# Runs each test's list command (see automated-tests.bash) in the variation's
# worktree: every one must exit 0 and print at least one test. Nothing is run,
# so tests written before the solution may fail. An entry naming its merge
# request (ASS-498) is listed on that merge request's branch (below), unless
# it is Merged — then on the checkout as it stands. Prints
# { tests, listed: [<line>…] }. Fails, naming the command, when one fails or finds nothing, or
# when the tests are not recorded.
#
# The tests are written before the solution (Generate Automated Tests comes
# before Generate Solution), so a list command must not need the solution:
# one that compiles the code under test (Go's `go test -list`, tsc, javac…)
# fails on every round while the tests call what the solution has yet to
# write, and the step loops until Blocked. Such a failure — its output a
# compiler's missing-symbol error (MISSING_SYMBOL) — is said as such, with
# what to record instead (a list command that reads the test names without
# compiling, e.g. a grep of the test file). Whatever failed is kept in the
# ticket's folder as automated-tests-check-<variation>.md (the harness's own
# file), which the step's next agent and Blocked's troubleshooter read: the
# check runs in control, whose output no agent would see otherwise. A pass
# removes it.
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../automated-tests.bash"
source "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/../work.bash"

[[ $# -eq 3 ]] || { echo "usage: automated-tests:verify-exist-and-runnable <project> <ticket-key> <variation>" >&2; exit 1; }
project="$1" key="$(upper "$2")" variation="$3"
command=automated-tests:verify-exist-and-runnable
# The check's own note in the ticket's folder; none when the ticket has no work folder.
note="$(work_path "$command" "$1" "$key" "$3" "automated-tests-check-$3.md" 2>/dev/null || true)"
# A compiler saying a name the code under test lacks: Go, TypeScript, Java/Kotlin, Rust, C#, Python's import.
MISSING_SYMBOL='undefined: [A-Za-z_]|has no field or method|error TS(2304|2305|2307|2339|2551|2724)|[Cc]annot find (symbol|name|module)|Unresolved reference|cannot find (function|value|type|struct|macro)|error\[E0(412|425|432|433)\]|error CS0(103|117|246)|cannot import name'
# failed <message> [<output>] — said on stderr, kept in the note, exit 1.
failed() {
  local message="$1" output="${2-}" hint=""
  if [[ -n "$output" ]] && grep -qE "$MISSING_SYMBOL" <<< "$output"; then
    hint="The list command compiles the code under test, which calls names the solution has not written yet (a compiler's missing-symbol error above): it fails on every round before Generate Solution. Record a list command that names the tests without compiling them — e.g. for Go \`grep -hoE '^func (Test|Example|Benchmark)[A-Za-z0-9_]*' <file>_test.go\`, not \`go test -list\` — its run command unchanged; Automated Testing runs it once the solution exists."
  fi
  echo "$command: $message" >&2
  [[ -z "$output" ]] || echo "$output" >&2
  [[ -z "$hint" ]] || echo "$command: $hint" >&2
  if [[ -n "$note" ]]; then
    { printf '# Automated tests check failed (%s)\n\n`%s %s %s %s` — %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$command" "$project" "$key" "$variation" "$message"
      [[ -z "$output" ]] || printf '\n```\n%s\n```\n' "$(tail -n 40 <<< "$output" | cut -c 1-300)"
      [[ -z "$hint" ]] || printf '\n%s\n' "$hint"
    } | replace_file "$note" || true
  fi
  exit 1
}
tests_setup "$command" "$1" "$key" "$3"

listed=()
# ASS-498: an entry naming its merge request — "merge-request": <id>, two
# merging into one repository — has its list command run with that merge
# request's branch checked out, then the repository put back where it was.
# The checkout's git, run where the tests run (as verify-success.sh's
# CHECKOUT): `to <branch>` checks out the branch in the repository holding it
# (locally or on origin), printing "<repository> <where it was>"; it refuses,
# changing nothing, when none has it or that one has changes not committed.
# `back <repository> <ref>` checks the ref out again. An entry whose merge
# request is Merged is listed where it stands, unswitched: the forge deleted
# the merged branch (every pass failing "no repository has …", a build loop).
SWITCH='set -euo pipefail
repos() { if git rev-parse --is-inside-work-tree > /dev/null 2>&1; then echo .; else for d in */; do [ -e "$d.git" ] && echo "${d%/}"; done; fi; return 0; }
case "$1" in
  to)
    r="$(repos | while read -r d; do git -C "$d" show-ref -q --verify "refs/heads/$2" || git -C "$d" show-ref -q --verify "refs/remotes/origin/$2" || continue; echo "$d"; break; done)"
    [ -n "$r" ] || { echo "no repository has $2" >&2; exit 1; }
    [ -z "$(git -C "$r" status --porcelain --untracked-files=no)" ] || { echo "$r has changes not committed" >&2; exit 1; }
    from="$(git -C "$r" symbolic-ref -q --short HEAD || git -C "$r" rev-parse HEAD)"
    git -C "$r" checkout -q "$2" || { echo "$r: could not check out $2" >&2; exit 1; }
    echo "$r $from" ;;
  back) git -C "$2" checkout -q "$3" ;;
esac'
switch() {
  if [[ -n "$vm" ]]; then machine_run --workdir "$where" "$vm" -- bash -c "$SWITCH" switch "$@" < /dev/null
  else (cd "$where" && bash -c "$SWITCH" switch "$@") < /dev/null; fi
}
restore=()
cleanup() { [[ ${#restore[@]} -eq 0 ]] || switch back "${restore[@]}" || true; }
trap cleanup EXIT

mrs='[]'
if jq -e 'any(.[]; has("merge-request"))' <<< "$tests" > /dev/null; then
  mrs="$(variation_field '[.["merge-request"] // [] | .[] | select(.id != null)]' automated-tests:verify-exist-and-runnable "$1" "$key" "$3")"
fi

while IFS= read -r entry; do
  list="$(jq -r .list <<< "$entry")"
  mr="$(jq -r '.["merge-request"] // empty' <<< "$entry")"
  if [[ -n "$mr" ]]; then
    branch="$(jq -r --argjson id "$mr" '.[] | select(.id == $id) | .branch // empty' <<< "$mrs")"
    [[ -n "$branch" ]] || failed "$key $3 has no merge request $mr planned (ticket:merge-request-plan): $list"
    # A merge request already Merged: the forge deleted its branch, its tests
    # are on the default branch now — listed on the checkout as it stands (at
    # this step, the default branch), not switched. Any other status with its
    # branch gone still fails below.
    if [[ "$(jq -r --argjson id "$mr" 'first(.[] | select(.id == $id)) | .status // empty' <<< "$mrs")" != Merged ]]; then
      moved="$(switch to "$branch" 2>&1)" || failed "could not check out merge request $mr's branch: $moved"
      read -r -a restore <<< "$moved"
    fi
  fi
  status=0
  out="$(in_project automated-tests:verify-exist-and-runnable "$1" "$where" "$list" "$vm" 2>&1)" || status=$?
  [[ $status -eq 0 ]] || failed "list command failed (exit $status): $list" "$out"
  [[ -n "${out//[[:space:]]/}" ]] || failed "found no test: $list"
  while IFS= read -r line; do [[ -z "${line//[[:space:]]/}" ]] || listed+=("$line"); done <<< "$out"
  if [[ ${#restore[@]} -gt 0 ]]; then switch back "${restore[@]}"; restore=(); fi
done < <(jq -c '.[]' <<< "$tests")
[[ -z "$note" ]] || rm -f "$note"
# The listed lines go to jq on stdin, one raw string each, never as --args:
# a line starting with "-" (yq's "---" between two files' documents) would be
# read as an option there, and jq would exit 2 on a check that passed.
if [[ ${#listed[@]} -eq 0 ]]; then
  jq -nc --argjson n "$(jq length <<< "$tests")" '{ tests: $n, listed: [] }'
else
  printf '%s\n' "${listed[@]}" | jq -Rnc --argjson n "$(jq length <<< "$tests")" '{ tests: $n, listed: [inputs] }'
fi
