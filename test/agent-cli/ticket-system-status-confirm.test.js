// The sprint's ticket-system-status is a copy of the ticket system's, and QA
// Testing acts on it. Two ways it came to say a status QA never set:
//   - acli exits 0 on a Jira transition it could not make, so the harness's
//     own move to In Testing was taken as made though Jira never had it;
//   - ticket-system-status-at was stamped before a transition that takes most
//     of a minute, so a downloader list read while it ran (fetched-at after
//     the stamp, the issue read before the transition landed) put the older
//     status back through ticket:sync.
// ticket:set-ticket-system-status now checks and retries the transition,
// stamps again once it took, and on a refusal puts the copy back and keeps
// the failure; a move whose paired status is refused still stands, saying
// so; and grouped-qa's Confirm QA's Status
// (ticket:refresh-ticket-system-status) reads the status live before QA
// Testing's exit is taken as QA's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, run, AGENT } from './harness-fixture.js';
import { answersGap } from '../../src/control/engine.js';

// A fake acli in <dir>/bin: `workitem transition` answers as acli does with --json — SUCCESS (the status file
// becoming the new status) unless <dir>/acli/refuse exists, always exit 0 — after sleeping <dir>/acli/sleep
// seconds; `workitem view` prints the status file's status. Every call is logged to <dir>/acli/calls.
function withAcli(f, status = 'In Progress') {
  const state = join(f.dir, 'acli'), bin = join(f.dir, 'bin');
  mkdirSync(state, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(state, 'status'), status);
  writeFileSync(join(bin, 'acli'), `#!/usr/bin/env bash
s="${state}"
echo "$*" >> "$s/calls"
if [ "$1 $2 $3" = "jira workitem transition" ]; then
  [ -f "$s/sleep" ] && sleep "$(cat "$s/sleep")"
  key="" to=""
  while [ $# -gt 0 ]; do case "$1" in --key) key="$2"; shift;; --status) to="$2"; shift;; esac; shift; done
  if [ -f "$s/refuse" ]; then
    printf '{"results":[{"status":"FAILURE","message":"no transition to %s","id":"%s"}],"totalCount":1,"successCount":0}' "$to" "$key"
  else
    printf '%s' "$to" > "$s/status"
    printf '{"results":[{"status":"SUCCESS","id":"%s"}],"totalCount":1,"successCount":1}' "$key"
  fi
  exit 0
fi
if [ "$1 $2 $3" = "jira workitem view" ]; then
  printf '{"key":"%s","fields":{"status":{"name":"%s"}}}' "$4" "$(cat "$s/status")"
  exit 0
fi
exit 9
`);
  chmodSync(join(bin, 'acli'), 0o755);
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, TRANSITION_RETRY_SECONDS: '0' };
  delete env.ACLI_DISABLED;
  return {
    env,
    agent: (...args) => run(AGENT, args, { env }),
    refuse: on => (on ? writeFileSync(join(state, 'refuse'), '') : rmSync(join(state, 'refuse'), { force: true })),
    jira: value => (value === undefined ? readFileSync(join(state, 'status'), 'utf8') : writeFileSync(join(state, 'status'), value)),
    slow: seconds => writeFileSync(join(state, 'sleep'), String(seconds)),
    calls: () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : []),
  };
}
const outcome = promise => promise.then(r => ({ code: 0, out: r.stdout ? JSON.parse(r.stdout) : null, stderr: r.stderr }), e => ({ code: e.code, out: e.stdout ? JSON.parse(e.stdout) : null, stderr: e.stderr }));
const ticket = f => f.sprint().features[0];
const edit = (f, change) => {
  const file = join(f.dir, 'projects', 'p', 'sprints', 'sprint-10', 'sprint.json');
  const sprint = JSON.parse(readFileSync(file, 'utf8'));
  change(sprint.features[0]);
  writeFileSync(file, JSON.stringify(sprint, null, 4));
};

test('a Jira transition acli could not make (exit 0, successCount 0) is retried, then fails: the copy put back as it was, the failure kept', async () => {
  const f = fixture(), a = withAcli(f);
  edit(f, t => { t['ticket-system-status-at'] = '2026-12-01T08:00:00Z'; });
  a.refuse(true);
  const r = await a.agent('ticket:set-ticket-system-status', 'p', 'ABC-3', 'In Testing').then(() => ({ code: 0 }), e => e);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /could not be moved to "In Testing" in Jira: no transition to In Testing/);
  assert.equal(a.calls().filter(c => /transition/.test(c)).length, 2, 'tried twice (TRANSITION_ATTEMPTS)');
  assert.match(a.calls().find(c => /transition/.test(c)), /--yes --json/);
  const t = ticket(f);
  assert.deepEqual([t['ticket-system-status'], t['ticket-system-status-at']], ['In Progress', '2026-12-01T08:00:00Z'], 'the copy says what Jira says');
  assert.deepEqual([t['ticket-system-status-failed'].status, t['ticket-system-status-failed'].error], ['In Testing', 'no transition to In Testing']);
  // Another status set that takes leaves the failure (Blocked's On Hold); the same status taking clears it.
  a.refuse(false);
  await a.agent('ticket:set-ticket-system-status', 'p', 'ABC-3', 'On Hold');
  assert.equal(ticket(f)['ticket-system-status-failed'].status, 'In Testing');
  await a.agent('ticket:set-ticket-system-status', 'p', 'ABC-3', 'In Testing');
  assert.equal(ticket(f)['ticket-system-status-failed'], undefined);
  assert.equal(ticket(f)['ticket-system-status'], 'In Testing');
});

test('a refused transition whose issue is at that status already (read live) is a success', async () => {
  const f = fixture(), a = withAcli(f, 'In Testing');
  a.refuse(true);
  await a.agent('ticket:set-ticket-system-status', 'p', 'ABC-3', 'In Testing');
  assert.equal(ticket(f)['ticket-system-status'], 'In Testing');
  assert.equal(ticket(f)['ticket-system-status-failed'], undefined);
  assert.equal(a.calls().filter(c => /transition/.test(c)).length, 1);
});

test('the status is stamped again once a slow transition landed, so a downloader list read while it ran does not take it back', async () => {
  const f = fixture(), a = withAcli(f, 'In Review');
  edit(f, t => { t['ticket-system-status'] = 'In Review'; });
  a.slow(2);
  const started = Date.now();
  await a.agent('ticket:set-ticket-system-status', 'p', 'ABC-3', 'In Testing');
  const at = Date.parse(ticket(f)['ticket-system-status-at']);
  assert.ok(at >= Math.floor((started + 2000) / 1000) * 1000, `stamped after the transition: ${ticket(f)['ticket-system-status-at']}`);
  // The downloader's list: read a second into the transition (Jira still In Review), synced after it.
  const fetchedAt = new Date(started + 1000).toISOString();
  const file = join(f.dir, 'sync.json');
  writeFileSync(file, JSON.stringify({ 'fetched-at': fetchedAt, tickets: [{ key: 'ABC-3', title: 'T', description: 'D', 'ticket-system-status': 'In Review', 'issue-type': 'Story' }] }));
  await run(AGENT, ['ticket:sync', 'p', 'sprint', file], { env: f.env });
  assert.equal(ticket(f)['ticket-system-status'], 'In Testing', 'the stale list does not overwrite the harness\'s later set');
});

test('a move whose paired status the ticket system refuses still stands, and says the status set failed', async () => {
  const f = fixture(), a = withAcli(f);
  const file = join(f.dir, 'engines', 'example-development', 'state-engine.json');
  const engine = JSON.parse(readFileSync(file, 'utf8'));
  engine.steps = engine.steps.map(s => (s.id === 'local-testing' ? { ...s, 'paired-ticket-system-status': 'In Testing' } : s));
  writeFileSync(file, JSON.stringify(engine));
  a.refuse(true);
  const { stdout } = await a.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'generate-solution', 'local-testing');
  assert.match(stdout, /^ticket:change-state: ABC-3 ticket system status → In Testing failed: .*no transition to In Testing/m);
  const t = ticket(f);
  assert.equal(t.variations[0]['harness-status'].state, 'local-testing', 'moved');
  assert.equal(t['ticket-system-status'], 'In Progress');
  assert.equal(t['ticket-system-status-failed'].status, 'In Testing');
});

// ABC-3 A in QA since 10:00 (a top-level move into qa), the sprint's copy saying `mirrored`.
function inQa(mirrored) {
  const f = fixture(), a = withAcli(f);
  edit(f, t => {
    t['ticket-system-status'] = mirrored;
    t.variations[0]['harness-status'] = { state: 'local-testing', 'state-engine': 'example-development' };
    t.variations[0]['state-changes'].push({ 'state-engine': 'example-development', 'from-state': 'generate-solution', 'to-state': 'local-testing', timestamp: '2026-12-01T10:00:00Z' });
  });
  return { f, a, refresh: () => outcome(a.agent('ticket:refresh-ticket-system-status', 'p', 'ABC-3', 'A', 'In', 'Testing')) };
}

test('Confirm QA\'s Status: the copy stale (a list read before the move to In Testing) and Jira In Testing — exit 3, back to waiting, the copy corrected and stamped', async () => {
  const { f, a, refresh } = inQa('In Review');
  a.jira('In Testing');
  const r = await refresh();
  assert.equal(r.code, 3, r.stderr);
  assert.deepEqual([r.out.status, r.out.mirrored, r.out.corrected, r.out.retried], ['In Testing', 'In Review', true, false]);
  assert.equal(ticket(f)['ticket-system-status'], 'In Testing');
  assert.ok(Date.parse(ticket(f)['ticket-system-status-at']) > Date.now() - 60_000);
});

test('Confirm QA\'s Status: QA moved it (Jira says so, no failed set of ours) — exit 0, the copy brought up to date, nothing transitioned', async () => {
  const { f, a, refresh } = inQa('In Testing');
  a.jira('In Progress');
  const r = await refresh();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.out.status, r.out.corrected], ['In Progress', true]);
  assert.equal(ticket(f)['ticket-system-status'], 'In Progress');
  // A failed set from before the variation entered its step is not this visit's: still QA's, nothing retried.
  edit(f, t => { t['ticket-system-status-failed'] = { status: 'In Testing', at: '2026-12-01T09:00:00Z', error: 'old' }; });
  assert.equal((await refresh()).code, 0);
  assert.equal(a.calls().filter(c => /transition/.test(c)).length, 0);
});

test('Confirm QA\'s Status: the harness\'s own move to In Testing never took — tried again: taken now exit 3; refused again exit 5, set-failed', async () => {
  const { f, a, refresh } = inQa('In Progress');
  edit(f, t => { t['ticket-system-status-failed'] = { status: 'In Testing', at: '2026-12-01T10:00:30Z', error: 'no transition to In Testing' }; });
  a.refuse(true);
  const refused = await refresh();
  assert.equal(refused.code, 5, refused.stderr);
  assert.equal(refused.out['set-failed'], true);
  assert.match(refused.out.error, /could not move the ticket to In Testing: .*no transition to In Testing/);
  assert.equal(ticket(f)['ticket-system-status'], 'In Progress');
  a.refuse(false);
  const taken = await refresh();
  assert.equal(taken.code, 3, taken.stderr);
  assert.deepEqual([taken.out.status, taken.out.retried], ['In Testing', true]);
  assert.equal(ticket(f)['ticket-system-status'], 'In Testing');
  assert.equal(ticket(f)['ticket-system-status-failed'], undefined);
});

test('Confirm QA\'s Status: an off-board or non-Jira ticket reads the sprint\'s status; Jira unreadable exits 1', async () => {
  const f = fixture();
  edit(f, t => { t['ticket-system-status'] = 'In Testing'; });
  const r = await outcome(f.agent('ticket:refresh-ticket-system-status', 'q', 'Q-1', 'A', 'In', 'Testing'));
  assert.equal(r.code, 0, r.stderr);   // Q-1 has no status: not In Testing
  const jira = await outcome(f.agent('ticket:refresh-ticket-system-status', 'p', 'ABC-3', 'A', 'In', 'Testing'));   // ACLI_DISABLED: unreadable
  assert.equal(jira.code, 1);
  assert.equal((await outcome(f.agent('ticket:refresh-ticket-system-status', 'p', 'ABC-3', 'A'))).code, 1, 'usage');
});

test('grouped-qa: QA Testing goes to Confirm QA\'s Status, not straight to blocked; its In Testing return is a no-op round (no visit); a variation there is in no gap', () => {
  const qa = JSON.parse(readFileSync(join(import.meta.dirname, '..', '..', 'engines', 'grouped-qa', 'state-engine.json'), 'utf8'));
  const step = id => qa.steps.find(s => s.id === id);
  assert.deepEqual(step('qa-testing')['exit-events'].map(e => e['move-to-state']), ['done', 'confirm-qa-status']);
  const confirm = step('confirm-qa-status');
  assert.equal(confirm['is-qa'], true);
  assert.match(confirm.action.command, /ticket:refresh-ticket-system-status \{project\} \{work-item\} \{variation\} In Testing --or In Acceptance$/);
  assert.deepEqual(confirm['exit-events'].map(e => [e.condition, e['move-to-state'], e.cause ?? null]), [
    [{ 'exit-code': 3 }, 'qa-testing', 'no-op-round'],
    [{ all: [{ 'exit-code': 0 }, { 'script-output': { status: 'Done' } }] }, 'done', null],
    [{ 'exit-code': 0 }, 'blocked', null],
    [{ not: { 'exit-code': 0 } }, 'blocked', null],
  ]);
  const top = { steps: [{ id: 'qa', sequence: 1, 'paired-ticket-system-status': 'In Testing', action: { type: 'state-engine', engine: 'grouped-qa' } }] };
  const at = state => ({ 'harness-status': { state: 'qa', 'state-engine': 'top', 'sub-status': { state, 'state-engine': 'grouped-qa' } } });
  assert.equal(answersGap(top, at('confirm-qa-status'), 'In Review', { 'grouped-qa': qa }), true);
  assert.equal(answersGap(top, at('qa-testing'), 'In Review', { 'grouped-qa': qa }), true);
});
