// merge-request:solution-heads — Generate Solution's no-op send-back guard
// (grouped-build's Note the Send-Back and Check the Solution Changed): the
// heads recorded at a send-back, compared once Generate Solution finished; a
// send-back that changed nothing is changed: false with the failure as the
// variation's feedback and a change-log entry; a first entry never is.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fakeForge } from '../support/fake-forge.js';

const run = promisify(execFile);
const AGENT = join(import.meta.dirname, '..', '..', 'agent.sh');
const APP = 'https://gitlab.com/g/app';
const HEAD = 'a'.repeat(40), NEW = 'c'.repeat(40);
const RUN = 'run-1111';
const CI = [
  '# CI check results — ABC-5 A, 2026-12-03T05:11:21Z', '',
  '## ✓ app: secret-scan (exit 0)', '', '`scan`', '```', 'no secrets', '```',
  '## ✗ app: validate-mr (lint) (exit 1)', '', 'New failure: the command exits 1, and 0 on master', '', '`bash lint.sh`', '',
  '```', '\x1b[32m12 tests, 12 passed, 0 warnings, 0 failures, 0 exceptions\x1b[0m',
  '\x1b[31mFAIL\x1b[0m - - main - CronJob \'ns/export\' has no trace coverage',
  '\x1b[31m30 tests, 29 passed, 0 warnings, 1 failure, 0 exceptions\x1b[0m', '```',
  '### On master (exit 0)', '', '```', 'FAIL on master is not ours', '```', ''].join('\n');

// Project p with ABC-5's variation A planned one merge request, !7 on app, Open; its run RUN's state changes as given.
async function guarded() {
  const dir = mkdtempSync(join(tmpdir(), 'heads-'));
  mkdirSync(join(dir, 'p', 'sprints', 'sprint-10'), { recursive: true });
  mkdirSync(join(dir, 'p', 'work', 'ABC-5'), { recursive: true });
  writeFileSync(join(dir, 'p', 'project.json'), JSON.stringify({ repositories: [{ url: APP }] }));
  writeFileSync(join(dir, 'p', 'sprints.json'), JSON.stringify({ list: [{ number: 10, 'is-active': true }] }));
  const sprint = join(dir, 'p', 'sprints', 'sprint-10', 'sprint.json');
  writeFileSync(sprint, JSON.stringify({ number: 10, bugs: [], spikes: [], features: [{ key: 'ABC-5', title: 'Close the account', variations: [{ name: 'A',
    'merge-request': [{ id: 1, repository: APP, branch: 'change/ABC-5-1', base: 'master', contents: 'x', 'depends-on': [], status: 'Open', key: '!7' }] }] }] }, null, 4));
  writeFileSync(join(dir, 'p', 'work', 'ABC-5', 'ci-checks-results-A.md'), CI);
  const assignments = join(dir, 'assignments.json');
  const forge = fakeForge();
  forge.route('glab', /^api projects\/g%2Fapp --hostname gitlab.com$/, { out: { default_branch: 'master' } });
  const head = (sha, response = {}) => forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/7 --hostname gitlab.com$/, { out: { iid: 7, state: 'opened', sha }, ...response });
  head(HEAD);
  const env = { env: { ...process.env, PROJECTS_DIR: dir, ASSIGNMENTS_FILE: assignments, PATH: forge.path } };
  const changes = list => writeFileSync(assignments, JSON.stringify({ assignments: [], 'transient-state-engines': [{ id: RUN, project: 'p', 'state-engine': 'grouped-build', state: list.at(-1)[1],
    parent: { 'work-item': 'ABC-5', variation: 'A', 'state-engine': 'x', state: 'build' },
    'state-changes': list.map(([from, to, at]) => ({ 'from-state': from, 'to-state': to, timestamp: at ?? '2026-01-01T10:00:00Z' })) }] }));
  const heads = async (...args) => {
    try { const { stdout, stderr } = await run(AGENT, ['merge-request:solution-heads', 'p', 'ABC-5', 'A', ...args], env); return { code: 0, out: JSON.parse(stdout), err: stderr }; }
    catch (e) { return { code: e.code, out: e.stdout, err: e.stderr }; }
  };
  const work = name => join(dir, 'p', 'work', 'ABC-5', name);
  return { dir, forge, head, changes, heads, work, sprint };
}

const FIRST = [[null, 'refresh-repositories'], ['refresh-repositories', 'generate-automated-tests'], ['generate-automated-tests', 'generate-solution'], ['generate-solution', 'check-solution-change']];
const SENT_BACK = [...FIRST.slice(0, -1), ['generate-solution', 'check-solution-change'], ['check-solution-change', 'await-dependencies'], ['await-dependencies', 'ci-checks'],
  ['ci-checks', 'note-send-back', '2026-01-01T11:00:00Z']];

test('no-op send-back guard: a first entry into Generate Solution is a change whatever its heads — never blocked', async () => {
  const g = await guarded();
  g.changes(FIRST);
  const r = await g.heads('compare', RUN);
  assert.equal(r.code, 0, r.err);
  assert.equal(r.out.changed, true);
  assert.equal(r.out['sent-back'], false);
  assert.equal(g.forge.log('glab').filter(l => /merge_requests/.test(l)).length, 0, 'no forge read');
  assert.ok(!existsSync(g.work('change-log-A.md')));
});

test('no-op send-back guard: heads recorded at the send-back; unchanged after Generate Solution, changed false with the failure as feedback and in the change log; a push is a change', async () => {
  const g = await guarded();
  g.changes(SENT_BACK);
  const noted = await g.heads('record', RUN);
  assert.equal(noted.code, 0, noted.err);
  assert.equal(noted.out['sent-back-by'], 'ci-checks');
  assert.deepEqual(noted.out.heads, [{ ref: 'id 1', id: 1, key: '!7', status: 'Open', head: HEAD }]);
  assert.deepEqual(JSON.parse(readFileSync(g.work('solution-heads-A.json'), 'utf8')), noted.out);
  g.changes([...SENT_BACK, ['note-send-back', 'generate-solution', '2026-01-01T11:00:05Z'], ['generate-solution', 'check-solution-change']]);
  const same = await g.heads('compare', RUN);
  assert.equal(same.code, 0, same.err);
  assert.equal(same.out.changed, false);
  assert.equal(same.out['sent-back-by'], 'ci-checks');
  assert.equal(same.out['ai-feedback-short'], 'Generate Solution changed nothing after CI Checks sent it back');
  assert.match(same.out['ai-feedback-long'], /✗ app: validate-mr \(lint\) \(exit 1\)/);
  assert.match(same.out['ai-feedback-long'], /FAIL - - main - CronJob 'ns\/export' has no trace coverage/);
  assert.match(same.out['ai-feedback-long'], /1 failure/);
  assert.doesNotMatch(same.out['ai-feedback-long'], /12 tests, 12 passed|on master is not ours|\x1b/, 'zero-failure summaries, the master run and colour codes left out');
  const log = readFileSync(g.work('change-log-A.md'), 'utf8');
  assert.match(log, /Check the Solution Changed: no change after a send-back/);
  assert.match(log, /validate-mr \(lint\)/);
  // A push to its branch: a change.
  g.head(NEW);
  const pushed = await g.heads('compare', RUN);
  assert.equal(pushed.code, 0, pushed.err);
  assert.equal(pushed.out.changed, true);
  assert.equal(pushed.out['ai-feedback-short'], undefined);
});

test('no-op send-back guard: a new merge request created is a change; no usable record or a forge failure never blocks', async () => {
  const g = await guarded();
  g.changes(SENT_BACK);
  await g.heads('record', RUN);
  g.changes([...SENT_BACK, ['note-send-back', 'generate-solution', '2026-01-01T11:00:05Z'], ['generate-solution', 'check-solution-change']]);
  // A second merge request planned and opened by Generate Solution.
  const sprint = JSON.parse(readFileSync(g.sprint, 'utf8'));
  sprint.features[0].variations[0]['merge-request'].push({ id: 2, repository: APP, branch: 'change/ABC-5-2', base: 'master', contents: 'y', 'depends-on': [], status: 'Open', key: '!8' });
  writeFileSync(g.sprint, JSON.stringify(sprint, null, 4));
  g.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/8 --hostname gitlab.com$/, { out: { iid: 8, state: 'opened', sha: NEW } });
  assert.equal((await g.heads('compare', RUN)).out.changed, true);
  // A forge read failing: exit 1, which the engine reads as a change.
  g.head(HEAD, { exit: 1 });
  assert.equal((await g.heads('compare', RUN)).code, 1);
  // A record of another run (stale): no heads recorded for this entry, a change.
  writeFileSync(g.work('solution-heads-A.json'), JSON.stringify({ run: 'other', at: '2026-01-01T11:00:01Z', 'sent-back-by': 'ci-checks', heads: [] }));
  const stale = await g.heads('compare', RUN);
  assert.equal(stale.out.changed, true);
  assert.match(stale.out.why, /no heads recorded/);
  // A record whose forge read failed (heads null): a change.
  g.head(HEAD, { exit: 1 });
  const failed = await g.heads('record', RUN);
  assert.equal(failed.code, 0, 'a send-back is never held for the forge');
  assert.equal(failed.out.heads, null);
  assert.equal((await g.heads('compare', RUN)).out.changed, true);
});

test('merge-request:solution-heads refuses a bad usage; agents cannot write its file', async () => {
  const g = await guarded();
  g.changes(FIRST);
  assert.equal((await g.heads('compare')).code, 1);
  assert.equal((await g.heads('peek', RUN)).code, 1);
  writeFileSync(join(g.dir, 'staged.json'), '{}');
  await assert.rejects(run(AGENT, ['work:write', 'p', 'ABC-5', 'A', 'solution-heads.json', join(g.dir, 'staged.json')], { env: { ...process.env, PROJECTS_DIR: g.dir } }), /the harness's own/);
});

test('no-op send-back guard: a send-back fixed in the recorded tests or the steps to test, nothing pushed, is a change; the change log alone is not', async () => {
  const g = await guarded();
  writeFileSync(g.work('automated-tests-A.json'), JSON.stringify([{ name: 'report totals', run: 'npm test -- test/reports/' }]));
  g.changes(SENT_BACK);
  const noted = await g.heads('record', RUN);
  assert.equal(noted.code, 0, noted.err);
  assert.match(noted.out.files['automated-tests-A.json'], /^[0-9a-f]{64}$/);
  assert.equal(noted.out.files['steps-to-test-A.md'], null);
  g.changes([...SENT_BACK, ['note-send-back', 'generate-solution', '2026-01-01T11:00:05Z'], ['generate-solution', 'check-solution-change']]);
  // Only the change log written ("no code change"): still no change.
  writeFileSync(g.work('change-log-A.md'), 'No code change.\n');
  assert.equal((await g.heads('compare', RUN)).out.changed, false);
  // The recorded run command's path filter corrected, nothing pushed: a change, the file named.
  writeFileSync(g.work('automated-tests-A.json'), JSON.stringify([{ name: 'report totals', run: 'npm test -- test/report/' }]));
  const fixed = await g.heads('compare', RUN);
  assert.equal(fixed.code, 0, fixed.err);
  assert.equal(fixed.out.changed, true);
  assert.deepEqual(fixed.out['files-changed'], ['automated-tests-A.json']);
  assert.equal(fixed.out['ai-feedback-short'], undefined);
  // Steps to test written where there were none: a change too.
  await g.heads('record', RUN);
  writeFileSync(g.work('steps-to-test-A.md'), '1. Open the report.\n');
  assert.deepEqual((await g.heads('compare', RUN)).out['files-changed'], ['steps-to-test-A.md']);
  // A record written before files were hashed compares the heads alone.
  const old = JSON.parse(readFileSync(g.work('solution-heads-A.json'), 'utf8'));
  delete old.files;
  writeFileSync(g.work('solution-heads-A.json'), JSON.stringify(old));
  assert.equal((await g.heads('compare', RUN)).out.changed, false);
});
