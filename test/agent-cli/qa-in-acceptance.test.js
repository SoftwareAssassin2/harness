// QA passes a ticket by moving it to an intermediate status (In Acceptance)
// that people own before Done. QA Testing read any status but Done, In
// Testing or none as QA sending the ticket back: through Confirm QA's Status
// to Blocked, whose On Hold replaced In Acceptance in the ticket system, then
// Blocked for Human, where none of the operator's choices worked (Resolved
// blocked again and pushed In Testing). Now the QA steps' qa-passed-statuses
// (engine.js qaPassedStatuses, default In Acceptance) are waited on as In
// Testing is: Confirm QA's Status sends the ticket back to wait (--or),
// ticket:qa-feedback resumes a block made on one at QA, and sync_paired_status
// never moves the ticket system out of one on a move into or out of QA — and
// puts it back when a ticket blocked on it returns to QA.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync, copyFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, run, AGENT } from './harness-fixture.js';

const ROOT = join(import.meta.dirname, '..', '..');
const write = (file, json) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(json)); };
const edit = (file, change) => { const json = JSON.parse(readFileSync(file, 'utf8')); change(json); writeFileSync(file, JSON.stringify(json, null, 4)); };
const outcome = promise => promise.then(r => ({ code: 0, out: r.stdout.trim().startsWith('{') ? JSON.parse(r.stdout) : r.stdout, stderr: r.stderr }),
  e => ({ code: e.code, out: e.stdout?.trim().startsWith('{') ? JSON.parse(e.stdout) : e.stdout, stderr: e.stderr }));

// ABC-3 A on engine `dev` (Release paired In Review; QA, is-qa, paired In Testing, running the real grouped-qa;
// Blocked and Blocked for Human paired On Hold), with a fake acli whose Jira status is `jira`; every call logged.
function setup({ jira = 'In Acceptance', status = jira } = {}) {
  const f = fixture();
  const at = (...rest) => join(f.dir, ...rest);
  mkdirSync(at('engines', 'grouped-qa'), { recursive: true });
  copyFileSync(join(ROOT, 'engines', 'grouped-qa', 'state-engine.json'), at('engines', 'grouped-qa', 'state-engine.json'));
  write(at('engines', 'dev', 'state-engine.json'), { steps: [
    { id: 'blocked-for-human', sequence: 0, 'is-blocked-state': true, 'follow-return-to-state': true, 'paired-ticket-system-status': 'On Hold', action: { type: 'human' },
      'exit-events': [{ condition: { 'human-review': 'Resolved' }, 'follow-return-to-state': true }, { condition: { 'human-review': 'Have AI Try Again to Unblock this Ticket' }, 'move-to-state': 'blocked' }] },
    { id: 'blocked', sequence: 0, 'follow-return-to-state': true, 'paired-ticket-system-status': 'On Hold', action: { type: 'none' }, 'exit-events': [{ condition: { always: true }, 'follow-return-to-state': true }] },
    { id: 'committed', sequence: 1, action: { type: 'none' } },
    { id: 'release', sequence: 2, 'paired-ticket-system-status': 'In Review', action: { type: 'none' }, 'exit-events': [{ condition: { always: true }, 'move-to-state': 'qa' }] },
    { id: 'qa', sequence: 3, 'is-qa': true, 'return-to-state': 'qa', 'paired-ticket-system-status': 'In Testing', action: { type: 'state-engine', engine: 'grouped-qa' },
      'exit-events': [{ condition: { all: [{ 'is-done': true }, { 'sub-engine-ended-at': 'blocked' }] }, 'move-to-state': 'blocked' }, { condition: { 'is-done': true }, 'move-to-state': 'done' }] },
    { id: 'done', sequence: 4, 'is-done': true, 'paired-ticket-system-status': 'Done', action: { type: 'none' } },
  ] });
  edit(at('projects', 'p', 'project.json'), p => { p['execution-state-engine'] = 'dev'; });
  const state = at('acli'), bin = at('bin');
  mkdirSync(state, { recursive: true });
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(state, 'status'), jira);
  writeFileSync(join(bin, 'acli'), `#!/usr/bin/env bash
s="${state}"
echo "$*" >> "$s/calls"
if [ "$1 $2 $3" = "jira workitem transition" ]; then
  key="" to=""
  while [ $# -gt 0 ]; do case "$1" in --key) key="$2"; shift;; --status) to="$2"; shift;; esac; shift; done
  printf '%s' "$to" > "$s/status"
  printf '{"results":[{"status":"SUCCESS","id":"%s"}],"totalCount":1,"successCount":1}' "$key"
  exit 0
fi
if [ "$1 $2 $3" = "jira workitem view" ]; then
  printf '{"key":"%s","fields":{"status":{"name":"%s"}}}' "$4" "$(cat "$s/status")"
  exit 0
fi
exit 0
`);
  chmodSync(join(bin, 'acli'), 0o755);
  const env = { ...f.env, PATH: `${bin}:${f.env.PATH}`, TRANSITION_RETRY_SECONDS: '0' };
  delete env.ACLI_DISABLED;
  const sprintFile = at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json');
  const c = (from, to, timestamp, extra = {}) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp, 'agent-dispatch-log': [], ...extra });
  const s = (from, to, timestamp) => c('qa', 'qa', timestamp, { 'sub-state-change': { 'state-engine': 'grouped-qa', 'from-state': from, 'to-state': to } });
  // place(changes, harnessStatus) — the variation's history and where it stands.
  const place = (changes, harnessStatus) => edit(sprintFile, sprint => {
    sprint.features[0]['ticket-system-status'] = status;
    Object.assign(sprint.features[0].variations[0], { 'harness-status': harnessStatus, 'state-changes': [c('committed', 'release', '2026-12-01T07:00:00Z'), ...changes] });
  });
  const intoQa = [c('release', 'qa', '2026-12-01T08:59:00Z', { 'ticket-system-status-was': 'In Review' }), s(null, 'qa-testing', '2026-12-01T09:00:00Z')];
  // As the stuck ticket stands: QA set In Acceptance, QA Testing went to Confirm QA's Status and on to blocked,
  // Blocked's On Hold replaced In Acceptance (the move's ticket-system-status-was), and Blocked for Human.
  const blockedOnAcceptance = [...intoQa, s('qa-testing', 'confirm-qa-status', '2026-12-01T10:00:00Z'), s('confirm-qa-status', 'blocked', '2026-12-01T10:00:05Z'),
    c('qa', 'blocked', '2026-12-01T10:00:06Z', { 'ticket-system-status-was': 'In Acceptance' }), c('blocked', 'blocked-for-human', '2026-12-01T10:01:00Z')];
  const agent = (...args) => outcome(run(AGENT, args, { env }));
  const calls = () => (existsSync(join(state, 'calls')) ? readFileSync(join(state, 'calls'), 'utf8').trim().split('\n') : []);
  const transitions = () => calls().filter(l => /transition/.test(l));
  const ticket = () => JSON.parse(readFileSync(sprintFile, 'utf8')).features[0];
  const jiraNow = () => readFileSync(join(state, 'status'), 'utf8');
  return { ...f, at, env, agent, place, intoQa, blockedOnAcceptance, transitions, ticket, jiraNow, c, s };
}

test('(1) Confirm QA\'s Status with Jira In Acceptance: exit 3 — back to QA Testing to wait (a no-op round), the copy corrected, nothing transitioned', async () => {
  const t = setup({ jira: 'In Acceptance', status: 'In Review' });
  t.place([...t.intoQa, t.s('qa-testing', 'confirm-qa-status', '2026-12-01T10:00:00Z')], { state: 'qa', 'state-engine': 'dev', 'sub-status': { state: 'confirm-qa-status', 'state-engine': 'grouped-qa' } });
  const command = JSON.parse(readFileSync(join(ROOT, 'engines', 'grouped-qa', 'state-engine.json'), 'utf8')).steps.find(x => x.id === 'confirm-qa-status').action.command;
  const argv = command.replace('{project}', 'p').replace('{work-item}', 'ABC-3').replace('{variation}', 'A').split(/\s+/).slice(1);
  const r = await t.agent(...argv);
  assert.equal(r.code, 3, r.stderr);
  assert.deepEqual([r.out.status, r.out.expected, r.out.corrected, r.out.retried], ['In Acceptance', 'In Testing', true, false]);
  assert.equal(t.ticket()['ticket-system-status'], 'In Acceptance');
  assert.deepEqual(t.transitions(), [], 'Jira never moved');
  assert.equal(t.jiraNow(), 'In Acceptance');
  // Without --or the old reading stands: In Acceptance is QA's move (exit 0).
  assert.equal((await t.agent('ticket:refresh-ticket-system-status', 'p', 'ABC-3', 'A', 'In', 'Testing')).code, 0);
  // The usage refuses a lone --or.
  assert.equal((await t.agent('ticket:refresh-ticket-system-status', 'p', 'ABC-3', 'A', '--or', 'In', 'Acceptance')).code, 1);
});

test('(1) a ticket waiting at QA Testing on In Acceptance is not Operator Needed', async () => {
  const t = setup();
  t.place(t.intoQa, { state: 'qa', 'state-engine': 'dev', 'sub-status': { state: 'qa-testing', 'state-engine': 'grouped-qa' } });
  const r = await t.agent('ticket:operator-needed', 'p');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual((r.out.p ?? []).filter(x => x.key === 'ABC-3'), [], JSON.stringify(r.out));
  // As it stood before the fix, Blocked for Human, it was.
  t.place(t.blockedOnAcceptance, { state: 'blocked-for-human', 'state-engine': 'dev' });
  const before = await t.agent('ticket:operator-needed', 'p');
  assert.equal((before.out.p ?? []).filter(x => x.key === 'ABC-3' && x.variation === 'A').length, 1, JSON.stringify(before.out));
});

test('the ticket system is never moved out of In Acceptance: into QA it is kept, and out of QA into Blocked it is kept', async () => {
  const t = setup();
  t.place([], { state: 'release', 'state-engine': 'dev' });
  const into = await t.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'release', 'qa');
  assert.equal(into.code, 0, into.stderr);
  assert.match(into.out, /ticket system status left at In Acceptance \(QA passed it; not moved to In Testing\)/);
  assert.deepEqual(t.transitions(), []);
  const out = await t.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'qa', 'blocked');
  assert.equal(out.code, 0, out.stderr);
  assert.deepEqual(t.transitions(), [], 'not On Hold');
  assert.equal(t.ticket()['ticket-system-status'], 'In Acceptance');
  assert.equal(t.ticket().variations[0]['state-changes'].at(-1)['ticket-system-status-was'], 'In Acceptance', 'kept for ticket:qa-feedback');
  // Another status at QA still follows the pairing.
  const other = setup({ jira: 'In Review' });
  other.place([], { state: 'release', 'state-engine': 'dev' });
  await other.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'release', 'qa');
  assert.equal(other.jiraNow(), 'In Testing');
});

test('(3) a ticket already Blocked for Human on In Acceptance (On Hold since): Resolved, back into QA, puts In Acceptance back — not In Testing — and QA Testing waits', async () => {
  const t = setup({ jira: 'On Hold' });
  t.place(t.blockedOnAcceptance, { state: 'blocked-for-human', 'state-engine': 'dev' });
  // Resolved with no to-state: control takes the exit, follow-return-to-state → qa (ticket:change-state).
  const choice = await t.agent('ticket:human-review', 'p', 'ABC-3', 'A', 'blocked-for-human', 'Resolved', '');
  assert.equal(choice.code, 0, choice.stderr);
  const back = await t.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'blocked-for-human', 'qa');
  assert.equal(back.code, 0, back.stderr);
  assert.match(back.out, /ticket system status → In Acceptance/);
  assert.equal(t.jiraNow(), 'In Acceptance');
  assert.equal(t.ticket()['ticket-system-status'], 'In Acceptance');
  assert.equal(t.ticket().variations[0]['harness-status'].state, 'qa');
  assert.ok(!t.transitions().some(l => /In Testing/.test(l)), t.transitions().join('\n'));
  // A ticket blocked on QA's own send-back (In Progress) returns to In Testing as before.
  const sent = setup({ jira: 'On Hold' });
  sent.place(sent.blockedOnAcceptance.map(x => (x['ticket-system-status-was'] === 'In Acceptance' ? { ...x, 'ticket-system-status-was': 'In Progress' } : x)), { state: 'blocked-for-human', 'state-engine': 'dev' });
  await sent.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'blocked-for-human', 'qa');
  assert.equal(sent.jiraNow(), 'In Testing');
});

test('(3) Have AI Try Again: Read QA\'s Feedback reads In Acceptance as QA passed — exit 0, the run done, nothing planned, no operator', async () => {
  const t = setup({ jira: 'On Hold' });
  t.place(t.blockedOnAcceptance.slice(0, -1), { state: 'blocked', 'state-engine': 'dev' });
  const r = await t.agent('ticket:qa-feedback', 'p', 'ABC-3', 'A');
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.out['qa-passed'], r.out['qa-sent-back'], r.out['qa-status'], r.out['own-branch-fix'], r.out['ai-feedback-short']], [true, false, 'In Acceptance', undefined, null]);
  assert.match(r.out.summary, /QA passed it \(In Acceptance\); back to QA/);
  const folder = t.at('projects', 'p', 'work', 'ABC-3');
  assert.ok(!existsSync(join(folder, 'execution-plan-A.md')), 'nothing planned');
  assert.match(readFileSync(join(folder, 'change-log-A.md'), 'utf8'), /QA Feedback\nQA passed the ticket/);
});
