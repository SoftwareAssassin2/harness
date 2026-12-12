#!/usr/bin/env bash
# Description: Run one read-only SQL statement against the project's production data through its production-query tool, on the Mac — db:query <project> <ticket-key> <variation> <sql-file|-> [--env <env>], the SQL on stdin with "-".
set -euo pipefail

# See query.js: refused (exit 3, saying why) unless project.json configures
# production-query and the SQL is a single read statement (sql-guard.js);
# the tool's output cut to max-rows lines, the tool killed after
# timeout-seconds (exit 124); every call logged to the ticket's
# db-queries-<variation>.md. From a VM, workstation or cloud VM it comes
# through the forwarder, its project, ticket and variation the caller's own
# and the SQL on stdin.
exec node "$(dirname "$(readlink -f "${BASH_SOURCE[0]}")")/query.js" "$@"
