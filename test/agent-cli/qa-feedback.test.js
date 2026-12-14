// grouped-blocked's Read QA's Feedback (ticket:qa-feedback): a block from QA
// Testing is QA sending the ticket back, and its reason is QA's comment, not
// the status Blocked's own paired status (On Hold) replaces. QA's status as
// the ticket moved into Blocked is kept on that change (sprint.bash
// sync_paired_status, ticket-system-status-was). A comment reporting failed
// acceptance criteria or tests sends the ticket back to build (own-branch-fix,
// source qa: its feedback in the plan and the change log); none, or one that
// waits on something outside the code, is the operator's, with QA's comment.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, run, AGENT } from './harness-fixture.js';
import { qaFeedback, FAILED, WAITING } from '../../src/agent-cli/ticket/qa-feedback.js';

const edit = (file, change) => { const json = JSON.parse(readFileSync(file, 'utf8')); change(json); writeFileSync(file, JSON.stringify(json, null, 4)); };
const write = (file, json) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(json)); };
const outcome = promise => promise.then(r => ({ code: 0, out: JSON.parse(r.stdout || 'null'), stderr: r.stderr }), e => ({ code: e.code, out: e.stdout ? JSON.parse(e.stdout) : null, stderr: e.stderr }));

const QA_FAILED = 'Acceptance Criteria Test: fail (AC2, AC3)\nAt pkg/report.go:80 it expects the total and gets 0.\nReturning to In Progress.';
const QA_WAITS = 'On hold: waiting for an account on the staging site before I can test this.';

// ABC-3 A on engine `dev` (Build, a group running sub-build with generate-solution; QA, a group running sub-qa whose
// qa-testing is-qa; Blocked paired On Hold), blocked from qa/qa-testing at 10:00, having entered qa-testing at 09:00.
function setup({ was = 'In Progress', status = 'On Hold', from = 'qa', left = 'qa-testing' } = {}) {
  const f = fixture();
  const at = (...rest) => join(f.dir, ...rest);
  const group = (id, sequence, engine, paired) => ({ id, sequence, 'return-to-state': id, 'paired-ticket-system-status': paired, action: { type: 'state-engine', engine }, 'exit-events': [{ condition: { 'is-done': true }, 'move-to-state': 'done' }] });
  write(at('engines', 'dev', 'state-engine.json'), { steps: [
    { id: 'blocked-for-human', sequence: 0, 'is-blocked-state': true, 'follow-return-to-state': true, 'paired-ticket-system-status': 'On Hold', action: { type: 'human' } },
    { id: 'blocked', sequence: 0, 'follow-return-to-state': true, 'paired-ticket-system-status': 'On Hold', action: { type: 'state-engine', engine: 'grouped-blocked' }, 'exit-events': [{ condition: { 'is-done': true }, 'follow-return-to-state': true }] },
    { id: 'committed', sequence: 1, action: { type: 'none' } },
    group('build', 2, 'sub-build', 'In Progress'), group('qa', 3, 'sub-qa', 'In Testing'),
    { id: 'done', sequence: 4, 'is-done': true, 'paired-ticket-system-status': 'Done', action: { type: 'none' } },
  ] });
  write(at('engines', 'sub-build', 'state-engine.json'), { steps: [
    { id: 'generate-solution', sequence: 1, action: { type: 'prompt', prompt: 'generate-solution-grouped' } },
    { id: 'check', sequence: 2, action: { type: 'script', command: './agent.sh ticket:set-paused {project} {ticket} {variation} false' } },
    { id: 'done', sequence: 3, 'is-done': true, action: { type: 'none' } }, { id: 'blocked', sequence: 4, 'is-done': true, action: { type: 'none' } },
  ] });
  write(at('engines', 'sub-qa', 'state-engine.json'), { steps: [
    { id: 'qa-testing', sequence: 1, 'is-qa': true, action: { type: 'none' } },
    { id: 'done', sequence: 2, 'is-done': true, action: { type: 'none' } }, { id: 'blocked', sequence: 3, 'is-done': true, action: { type: 'none' } },
  ] });
  edit(at('projects', 'p', 'project.json'), p => { p['execution-state-engine'] = 'dev'; });
  const c = (from, to, timestamp, sub, extra = {}) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp, 'agent-dispatch-log': [], ...(sub ? { 'sub-state-change': sub } : {}), ...extra });
  const s = (group, engine, from, to, timestamp) => c(group, group, timestamp, { 'state-engine': engine, 'from-state': from, 'to-state': to });
  const into = from === 'qa'
    ? [c('build', 'qa', '2026-12-01T08:59:00Z'), s('qa', 'sub-qa', null, 'qa-testing', '2026-12-01T09:00:00Z'), s('qa', 'sub-qa', 'qa-testing', 'blocked', '2026-12-01T10:00:00Z')]
    : [s('build', 'sub-build', 'generate-solution', left, '2026-12-01T09:30:00Z'), s('build', 'sub-build', left, 'blocked', '2026-12-01T10:00:00Z')];
  edit(at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    sprint.features[0]['ticket-system-status'] = status;
    Object.assign(sprint.features[0].variations[0], { 'harness-status': { state: 'blocked', 'state-engine': 'dev' },
      'state-changes': [c('committed', 'build', '2026-12-01T07:00:00Z'), s('build', 'sub-build', null, 'generate-solution', '2026-12-01T07:00:00Z'),
        ...into, c(from, 'blocked', '2026-12-01T10:00:01Z', null, was ? { 'ticket-system-status-was': was } : {})] });
  });
  const folder = at('projects', 'p', 'work', 'ABC-3');
  mkdirSync(folder, { recursive: true });
  const comments = list => writeFileSync(join(folder, 'jira-comments.json'), JSON.stringify(Object.fromEntries(list.map((c, i) => [String(i + 1), { author: 'QA Engineer', updated: c.created, ...c }]))));
  const read = name => (existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : '');
  return { ...f, at, folder, comments, read, qa: (env = f.env) => outcome(run(AGENT, ['ticket:qa-feedback', 'p', 'ABC-3', 'A'], { env })) };
}

test('QA failed acceptance criteria (its status In Progress, replaced by Blocked\'s On Hold): back to build with QA\'s comment in the plan and the change log, own-branch-fix source qa, resuming at Build', async () => {
  const s = setup();
  s.comments([{ created: '2026-12-01T08:00:00Z', body: 'An older comment, before QA: Fails sometimes?' }, { created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const r = await s.qa();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.out['own-branch-fix'], r.out['own-branch-source'], r.out['qa-sent-back'], r.out['qa-status'], r.out['resume-at']], [true, 'qa', true, 'In Progress', 'build']);
  assert.equal(r.out['qa-comment'], QA_FAILED);
  assert.deepEqual([r.out['ai-feedback-short'], r.out['ai-feedback-long']], [null, null]);
  assert.match(r.out.summary, /^QA sent it back \(In Progress\): Acceptance Criteria Test: fail \(AC2, AC3\)/);
  const plan = s.read('execution-plan-A.md');
  assert.match(plan, /^## Own-branch fix \(\d{4}-\d\d-\d\d, Blocked, variation A, attempt 1\): QA sent it back/);
  assert.match(plan, /QA moved the ticket to In Progress from In Testing \(qa\/qa-testing\)/);
  assert.match(plan, /> At pkg\/report\.go:80 it expects the total and gets 0\./);
  assert.doesNotMatch(plan, /An older comment/, 'only QA\'s comments since the ticket entered QA');
  assert.match(s.read('change-log-A.md'), /Blocked, QA Feedback\nQA sent the ticket back from qa\/qa-testing \(ticket system: In Progress\)/);
});

test('QA put it on hold waiting on something outside the code, or said nothing: Blocked for Human, its feedback QA\'s status and comment', async () => {
  const s = setup({ was: 'On Hold (QA)' });
  s.comments([{ created: '2026-12-01T09:50:00Z', body: QA_WAITS }]);
  const r = await s.qa();
  assert.equal(r.code, 4, r.stderr);
  assert.equal(r.out['qa-sent-back'], false);
  assert.equal(r.out['ai-feedback-short'], 'QA set On Hold (QA): On hold: waiting for an account on the staging site before I can test this.');
  assert.match(r.out['ai-feedback-long'], /waiting for an account on the staging site/);
  assert.equal(s.read('execution-plan-A.md'), '', 'nothing planned');
  assert.match(s.read('change-log-A.md'), /QA Feedback\nQA's block, for the operator/);
  const none = setup();
  const n = await none.qa();
  assert.equal(n.code, 4, n.stderr);
  assert.equal(n.out['ai-feedback-short'], 'QA set In Progress with no comment');
  assert.equal(n.out['qa-comment'], null);
});

test('not QA\'s block — another step\'s, QA\'s status Done, or In Testing with no failure reported (its visits ran out) — exits 3, nothing written', async () => {
  const other = setup({ from: 'build', left: 'check', was: null, status: 'On Hold' });
  const r = await other.qa();
  assert.equal(r.code, 3, r.stderr);
  assert.deepEqual(r.out['qa-sent-back'], false);
  assert.match(r.out['qa-why'], /blocked at build\/check, no QA step/);
  const done = setup({ was: 'Done' });
  done.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const d = await done.qa();
  assert.equal(d.code, 3, d.stderr);
  assert.match(d.out['qa-why'], /said Done/);
  const testing = setup({ was: 'In Testing' });
  testing.comments([{ created: '2026-12-01T09:40:00Z', body: 'Still testing; looks good so far.' }]);
  const t = await testing.qa();
  assert.equal(t.code, 3, t.stderr);
  assert.match(t.out['qa-why'], /said In Testing/);
  assert.equal(other.read('change-log-A.md'), '');
  assert.equal(testing.read('change-log-A.md'), '');
});

test('a QA block whose latest QA comment since QA reports failures is never handed back to QA Testing: still In Testing as it was blocked (its visits ran out), it goes back to build', async () => {
  const s = setup({ was: 'In Testing' });
  s.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const r = await s.qa();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.out['own-branch-fix'], r.out['qa-sent-back'], r.out['resume-at']], [true, true, 'build']);
});

test('the sequence: QA moves the ticket off In Testing with a failing comment, QA Testing sends it to Blocked, whose own On Hold replaces QA\'s status — QA\'s status and failure are read, not the harness\'s On Hold', async () => {
  // In QA (sub-qa's qa-testing) with the ticket In Testing; QA moves it to In Progress (the downloader's sync) and comments.
  const s = setup({ was: null, status: 'In Testing' });
  edit(s.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    const t = sprint.features[0], v = t.variations[0];
    t['ticket-system-status'] = 'In Progress';
    v['state-changes'] = v['state-changes'].slice(0, -1);   // still in qa, blocked inside its run
    v['harness-status'] = { state: 'qa', 'state-engine': 'dev', 'sub-status': { state: 'blocked', 'state-engine': 'sub-qa' } };
  });
  s.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  // The QA group ends at blocked: control moves the variation to Blocked, whose paired status the harness sets.
  const moved = await run(AGENT, ['ticket:change-state', 'p', 'ABC-3', 'A', 'qa', 'blocked'], { env: s.env });
  assert.match(moved.stdout, /ticket system status → On Hold$/m);
  const sprint = JSON.parse(readFileSync(s.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), 'utf8'));
  assert.equal(sprint.features[0]['ticket-system-status'], 'On Hold', 'the harness\'s own');
  assert.equal(sprint.features[0].variations[0]['state-changes'].at(-1)['ticket-system-status-was'], 'In Progress', 'QA\'s kept on the move');
  const r = await s.qa();
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual([r.out['qa-sent-back'], r.out['qa-status'], r.out['resume-at']], [true, 'In Progress', 'build'], 'back to build with QA\'s failure, never to QA Testing');
  assert.doesNotMatch(JSON.stringify(r.out), /QA set On Hold/);
});

test('the harness\'s own move to In Testing refused by the ticket system since the ticket entered QA: not QA\'s — Blocked for Human saying so, QA\'s comments not read', async () => {
  const s = setup({ was: 'In Progress' });
  edit(s.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    sprint.features[0]['ticket-system-status-failed'] = { status: 'In Testing', at: '2026-12-01T08:59:40Z', error: 'no transition to In Testing from In Progress' };
  });
  s.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const r = await s.qa();
  assert.equal(r.code, 4, r.stderr);
  assert.equal(r.out['qa-set-failed'], true);
  assert.equal(r.out['ai-feedback-short'], 'The harness could not move the ticket to In Testing');
  assert.match(r.out['ai-feedback-long'], /no transition to In Testing from In Progress/);
  assert.equal(s.read('execution-plan-A.md'), '', 'nothing sent back');
  // A failure from before the ticket entered QA is not this one's: QA's comment decides.
  const old = setup({ was: 'In Progress' });
  edit(old.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    sprint.features[0]['ticket-system-status-failed'] = { status: 'In Testing', at: '2026-11-20T08:00:00Z', error: 'old' };
  });
  old.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  assert.equal((await old.qa()).code, 0);
});

test('with no status kept on the change, QA\'s is the ticket\'s status now unless it is Blocked\'s own (On Hold); the comment still decides', async () => {
  const s = setup({ was: null, status: 'Reopened' });
  s.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const r = await s.qa();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.out['qa-status'], 'Reopened');
  const held = setup({ was: null, status: 'On Hold' });
  held.comments([{ created: '2026-12-01T09:40:00Z', body: QA_FAILED }]);
  const h = await held.qa();
  assert.equal(h.code, 0, h.stderr);
  assert.equal(h.out['qa-status'], 'not known');
});

test('a Jira project\'s comments are fetched again first (acli), so a comment the downloader has not synced yet is read', async () => {
  const s = setup();
  const bin = join(s.dir, 'bin');
  mkdirSync(bin, { recursive: true });
  const page = JSON.stringify({ comments: [{ id: '9', author: { displayName: 'QA Engineer' }, created: '2026-12-01T09:45:00Z', updated: '2026-12-01T09:45:00Z', body: QA_FAILED }] });
  writeFileSync(join(bin, 'acli'), `#!/usr/bin/env bash\n[ "$1 $2 $3 $4" = "jira workitem comment list" ] || exit 9\nprintf '%s' '${page.replace(/'/g, "'\\''")}'\n`);
  chmodSync(join(bin, 'acli'), 0o755);
  const env = { ...s.env, PATH: `${bin}:${s.env.PATH}` };
  delete env.ACLI_DISABLED;
  const r = await s.qa(env);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.out['qa-comment'], QA_FAILED);
  assert.equal(JSON.parse(s.read('jira-comments.json'))['9'].body, QA_FAILED, 'kept as the downloader keeps them');
});

test('undated comments (acli prints no dates, REST could not give them) are not dropped: QA\'s newest, by Jira id, still sends the ticket back; one whose id is older than a comment dated before QA is left out', async () => {
  const s = setup();
  writeFileSync(join(s.folder, 'jira-comments.json'), JSON.stringify({
    100: { author: 'Dev', created: '2026-12-01T08:00:00Z', updated: null, body: 'Before QA: this fails on staging sometimes' },
    90: { author: 'Dev', created: null, updated: null, body: 'Older still: missing data' },
    120: { author: 'QA Engineer', created: null, updated: null, body: QA_FAILED },
    110: { author: 'QA Engineer', created: null, updated: null, body: 'Starting testing now.' },
  }));
  const r = await s.qa();
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.out['qa-comment'], QA_FAILED);
  const plan = s.read('execution-plan-A.md');
  assert.match(plan, /Starting testing now/);
  assert.doesNotMatch(plan, /Before QA|Older still/);
  const all = setup();
  all.comments([{ created: null, body: 'Earlier note' }, { created: null, body: QA_FAILED }]);
  const a = await all.qa();
  assert.equal(a.code, 0, a.stderr);
  assert.equal(a.out['qa-comment'], QA_FAILED, 'every comment undated: the newest id decides');
});

test('ticket:change-state keeps the status the step\'s paired status replaces on the move (ticket-system-status-was): QA\'s own, as the QA step sends the ticket to Blocked', async () => {
  const s = setup();
  edit(s.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    sprint.features[0]['ticket-system-status'] = 'In Progress';
    const v = sprint.features[0].variations[0];
    v['harness-status'] = { state: 'qa', 'state-engine': 'dev' };
    v['state-changes'] = v['state-changes'].slice(0, -1);
  });
  await s.agent('ticket:change-state', 'p', 'ABC-3', 'A', 'qa', 'blocked');
  const sprint = JSON.parse(readFileSync(s.at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), 'utf8'));
  assert.equal(sprint.features[0]['ticket-system-status'], 'On Hold');
  assert.equal(sprint.features[0].variations[0]['state-changes'].at(-1)['ticket-system-status-was'], 'In Progress');
});

test('qa-feedback.js: what reads as a failure in the ticket\'s work, and what as a wait outside it; unreadable input is no QA block', () => {
  for (const body of [QA_FAILED, 'AC1 does not work: the export button is missing', 'Expected 3 rows but got 2', 'Found a bug in the date filter', 'Test case 4 failed']) assert.ok(FAILED.test(body) && !WAITING.test(body), body);
  for (const body of [QA_WAITS, 'Blocked by DEMO-2: needs it deployed first', 'Need access to the admin panel', 'Will test once it is deployed to staging, on hold until deployed']) assert.ok(WAITING.test(body), body);
  assert.ok(!FAILED.test('Looks good, all passed. Will finish tomorrow.'));
  assert.equal(qaFeedback({ engine: 'none', engineFiles: [] }).qa, false);
});
