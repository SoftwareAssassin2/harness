// project:check-on-master (ASS-163 AC1) — the operator's decision box, made
// deterministic: is the failure Troubleshoot attributed to a project's own
// code a problem on the latest master? The project's master CI for the same
// job is asked, read-only (glab for GitLab, gh for GitHub): the latest
// finished master pipeline that ran the job, and its result. Failed there:
// present (exit 0) — a project bug may be raised; passed: absent (exit 3) —
// our environment or access; no such job, an unfinished result, nothing
// named, or the forge unreachable: unknown (exit 4) — not proven, no bug,
// the operator asked. The evidence is printed either way. On the harness
// project (its project issues are the harness's own backlog) nothing is
// checked (exit 2). glab and gh are test/support/fake-forge.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture, run, AGENT } from './harness-fixture.js';
import { fakeForge } from '../support/fake-forge.js';

const GITLAB = 'https://gitlab.com/example/identity';
const GITHUB = 'https://github.com/o/tools';
const PIPELINE = id => ({ id, sha: `sha${id}`, web_url: `${GITLAB}/-/pipelines/${id}` });
const JOB = (name, status) => ({ name, status, web_url: `${GITLAB}/-/jobs/9${status.length}` });

function project() {
  const f = fixture(), forge = fakeForge();
  const env = { ...f.env, PATH: forge.path };
  const check = (...args) => run(AGENT, ['project:check-on-master', ...args], { env }).then(r => ({ code: 0, out: JSON.parse(r.stdout) }), e => ({ code: e.code, out: e.stdout ? JSON.parse(e.stdout) : undefined, stderr: e.stderr }));
  const edit = (path, change) => { const file = join(f.dir, ...path); const j = JSON.parse(readFileSync(file, 'utf8')); change(j); writeFileSync(file, JSON.stringify(j)); };
  return { ...f, forge, check, edit };
}
const pipelines = (f, list, ref = 'master') => f.forge.route('glab', new RegExp(`^api projects/example%2Fidentity/pipelines\\?ref=${ref}&scope=finished&per_page=20 --hostname gitlab\\.com$`), { out: list });
const jobs = (f, id, list) => f.forge.route('glab', new RegExp(`^api projects/example%2Fidentity/pipelines/${id}/jobs\\?per_page=100 --hostname gitlab\\.com$`), { out: list });
const forgeCalls = f => [...f.forge.log('glab'), ...f.forge.log('gh')].filter(l => l !== 'auth status');

test('AC1/AC2: a job that failed on the latest master pipeline is present on master (exit 0), the pipeline, commit and job given as evidence', async () => {
  const f = project();
  pipelines(f, [PIPELINE(12)]);
  jobs(f, 12, [JOB('lint', 'success'), JOB('test:keycloak', 'failed')]);
  const { code, out } = await f.check('p', GITLAB, 'test:keycloak');
  assert.equal(code, 0);
  assert.equal(out['on-master'], 'present');
  assert.equal(out['master-evidence'], `${GITLAB} master: job test:keycloak failed — ${GITLAB}/-/jobs/96, pipeline ${GITLAB}/-/pipelines/12 at sha12`);
  assert.ok(forgeCalls(f).every(c => c.startsWith('api projects/') && !/-X|--method/.test(c)), 'read-only GETs');
});

test('AC1/AC3: a job that passed on the latest master pipeline is absent on master (exit 3): our environment or access', async () => {
  const f = project();
  pipelines(f, [PIPELINE(12)]);
  jobs(f, 12, [JOB('test:keycloak', 'success')]);
  const { code, out } = await f.check('p', `${GITLAB}.git/`, 'test:keycloak');
  assert.equal(code, 3);
  assert.equal(out['on-master'], 'absent');
  assert.match(out['master-evidence'], /job test:keycloak success — .*pipeline .*\/pipelines\/12 at sha12$/);
});

test('AC1: the latest master pipeline that ran the job is the one read — a newer one without it is passed over; the branch is the one project.json gives the repository, master by default', async () => {
  const f = project();
  f.edit(['projects', 'p', 'project.json'], p => { p.repositories = [{ url: `${GITLAB}.git`, 'work-space': { branch: 'main' } }]; });
  pipelines(f, [PIPELINE(13), PIPELINE(12)], 'main');
  jobs(f, 13, [JOB('docs', 'success')]);
  jobs(f, 12, [JOB('test:keycloak', 'failed')]);
  const { code, out } = await f.check('p', GITLAB, 'test:keycloak');
  assert.equal(code, 0);
  assert.match(out['master-evidence'], /^https:\/\/gitlab\.com\/example\/identity main: job test:keycloak failed .*pipelines\/12 at sha12$/);
});

test('AC1: a GitHub repository is asked of gh — the latest completed master workflow run with the job, and its conclusion', async () => {
  const f = project();
  f.forge.route('gh', /^api repos\/o\/tools\/actions\/runs\?branch=master&status=completed&per_page=20$/, { out: { workflow_runs: [{ id: 7, head_sha: 'abc', html_url: `${GITHUB}/actions/runs/7` }] } });
  f.forge.route('gh', /^api repos\/o\/tools\/actions\/runs\/7\/jobs\?per_page=100$/, { out: { jobs: [{ name: 'unit', conclusion: 'failure', html_url: `${GITHUB}/actions/runs/7/job/1` }] } });
  const { code, out } = await f.check('p', GITHUB, 'unit');
  assert.equal(code, 0);
  assert.equal(out['master-evidence'], `${GITHUB} master: job unit failure — ${GITHUB}/actions/runs/7/job/1, pipeline ${GITHUB}/actions/runs/7 at abc`);
  f.forge.route('gh', /^api repos\/o\/tools\/actions\/runs\/7\/jobs\?per_page=100$/, { out: { jobs: [{ name: 'unit', conclusion: 'success', html_url: 'u' }] } });
  assert.equal((await f.check('p', GITHUB, 'unit')).code, 3);
  assert.deepEqual(f.forge.log('glab').filter(l => l !== 'auth status'), []);
});

test('AC5: missing master evidence is unknown (exit 4) — not proven, so no bug: no master pipeline ran the job, its result is not a pass or a fail, or the forge cannot be reached; the operator is told what to check', async () => {
  const f = project();
  pipelines(f, [PIPELINE(12)]);
  jobs(f, 12, [JOB('lint', 'failed')]);
  let r = await f.check('p', GITLAB, 'test:keycloak');
  assert.equal(r.code, 4);
  assert.equal(r.out['on-master'], 'unknown');
  assert.match(r.out['master-evidence'], /no finished master pipeline of the last 20 ran job test:keycloak/);
  assert.equal(r.out['ai-feedback-short'], 'Not proven on master: no project bug raised');
  assert.match(r.out['ai-feedback-long'], /Check job test:keycloak on https:\/\/gitlab\.com\/example\/identity's master/);

  jobs(f, 12, [JOB('test:keycloak', 'canceled')]);
  r = await f.check('p', GITLAB, 'test:keycloak');
  assert.deepEqual([r.code, r.out['on-master']], [4, 'unknown']);
  assert.match(r.out['master-evidence'], /job test:keycloak canceled/);

  f.forge.route('glab', /pipelines\?/, { out: '401 Unauthorized', exit: 1 });
  r = await f.check('p', GITLAB, 'test:keycloak');
  assert.deepEqual([r.code, r.out['on-master']], [4, 'unknown']);
  assert.match(r.out['master-evidence'], /could not ask glab: 401 Unauthorized/);
});

test('AC5: no repository or job named, or a url on no forge, is unknown (exit 4), no forge asked', async () => {
  const f = project();
  for (const [url, job] of [['-', 'unit'], [GITLAB, '-'], ['git@gitlab.com:g/x.git', 'unit']]) {
    const r = await f.check('p', url, job);
    assert.deepEqual([r.code, r.out['on-master']], [4, 'unknown'], `${url} ${job}`);
  }
  assert.deepEqual(forgeCalls(f), []);
});

test('ASS-492 AC4: nothing named — the not-proven feedback prints no blank placeholders ("job - on -\'s master"): it says Troubleshoot named no failing check and gives the Blocked run\'s summary, root cause, Classify\'s reasoning and missing change; the run optional', async () => {
  const f = project();
  const RUN = '77777777-7777-4777-8777-777777777777';
  f.edit(['assignments.json'], a => { a['transient-state-engines'] = [...(a['transient-state-engines'] ?? []), { id: RUN, project: 'p', 'state-engine': 'grouped-blocked', state: 'check-on-master', 'is-done': false,
    'structured-output': { summary: 'the indicator never reaches users', 'root-cause': 'the work is incomplete: the app still pins preview.83', reasoning: 'own work incomplete: a new third MR', 'own-branch': true,
      'missing-change': 'bump @scope/* to preview.85', 'missing-change-repository': 'https://gitlab.com/g/app' } }]; });
  for (const [url, job] of [['-', '-'], ['-', 'unit'], [GITLAB, '-']]) {
    const r = await f.check('p', url, job, RUN);
    assert.deepEqual([r.code, r.out['on-master']], [4, 'unknown'], `${url} ${job}`);
    assert.equal(r.out['ai-feedback-short'], 'Not proven on master: Troubleshoot named no failing check');
    const long = r.out['ai-feedback-long'];
    assert.doesNotMatch(long, /job - |on -'s|Check job/, `${url} ${job}: no blank placeholders`);
    assert.match(long, /^Blocked put the cause in the project's code, but Troubleshoot named no failing check \(no repository and CI job\), so the latest master was not checked and no project bug was raised\.$/m);
    assert.match(long, /^Summary: the indicator never reaches users$/m);
    assert.match(long, /^Root cause: the work is incomplete: the app still pins preview\.83$/m);
    assert.match(long, /^Classify: own work incomplete: a new third MR$/m);
    assert.match(long, /^Missing change: bump @scope\/\* to preview\.85 in https:\/\/gitlab\.com\/g\/app$/m);
    assert.match(long, /ticket:add-merge-request/);
  }
  // No run given, or one not found: the same text without the finding.
  for (const extra of [[], ['88888888-8888-4888-8888-888888888888']]) {
    const r = await f.check('p', '-', '-', ...extra);
    assert.equal(r.code, 4);
    assert.doesNotMatch(r.out['ai-feedback-long'], /job - |on -'s|Summary:/);
  }
  assert.deepEqual(forgeCalls(f), []);
});

test('an own-branch cause (Classify\'s own-branch: true) is never a master bug — not checked (exit 5), no forge asked, its feedback for the operator saying the own-branch fix could not show it; own-branch false, or no run, master asked as before', async () => {
  const f = project();
  const RUN = '99999999-9999-4999-8999-999999999999', OTHER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const found = { summary: 'the MR\'s pgTAP job fails on its own test script change', 'root-cause': 'the ticket\'s own edit to e2e/concurrency/run.sh', reasoning: 'project, own-branch true: its own edit',
    'own-branch': true, 'failing-repository': GITLAB, 'failing-job': 'db-pgtap', 'failing-file': 'e2e/concurrency/run.sh' };
  f.edit(['assignments.json'], a => { a['transient-state-engines'] = [...(a['transient-state-engines'] ?? []),
    { id: RUN, project: 'p', 'state-engine': 'grouped-blocked', state: 'check-on-master', 'is-done': false, 'structured-output': found },
    { id: OTHER, project: 'p', 'state-engine': 'grouped-blocked', state: 'check-on-master', 'is-done': false, 'structured-output': { ...found, 'own-branch': false } }]; });
  const r = await f.check('p', GITLAB, 'db-pgtap', RUN);
  assert.equal(r.code, 5, r.stderr);
  assert.equal(r.out['on-master'], 'not-checked');
  assert.match(r.out['master-evidence'], /own branch: a failure its own change causes is not expected on master/);
  assert.equal(r.out['ai-feedback-short'], 'Own-branch failure not shown: no project bug raised');
  assert.match(r.out['ai-feedback-long'], /^Blocked put the failure in this ticket's own branch, so the latest master was not checked and no project bug was raised, but the own-branch fix could not show e2e\/concurrency\/run\.sh to be one this ticket's branch or merge requests in https:\/\/gitlab\.com\/example\/identity add or change\.$/m);
  assert.match(r.out['ai-feedback-long'], /^Classify: project, own-branch true: its own edit$/m);
  assert.doesNotMatch(r.out['ai-feedback-long'], /Not proven on master|last 20/);
  assert.match(r.stderr, /not checked: Classify put the cause in the ticket's own branch, never a master bug/);
  assert.deepEqual(forgeCalls(f), [], 'master not asked');
  // own-branch false, or no run: master asked as before.
  pipelines(f, [PIPELINE(12)]);
  jobs(f, 12, [JOB('db-pgtap', 'failed')]);
  for (const extra of [[OTHER], []]) assert.equal((await f.check('p', GITLAB, 'db-pgtap', ...extra)).code, 0, `${extra}`);
});

test('the GitLab project asked is the configured repository\'s full path, never the group Troubleshoot guessed: a named repository is mapped to project.json\'s url (same url, else its last segment), its namespace URL-encoded, nested subgroups too', async () => {
  const f = project();
  const INGEST = 'https://gitlab.com/example-group/example-ingest', NESTED = 'https://gitlab.com/example-group/platform/data/example-loader';
  f.edit(['projects', 'p', 'project.json'], p => { p.repositories = [{ url: `${INGEST}.git` }, { url: NESTED, 'work-space': { branch: 'main' } }]; });
  const route = (path, ref) => {
    f.forge.route('glab', new RegExp(`^api projects/${path}/pipelines\\?ref=${ref}&scope=finished&per_page=20 --hostname gitlab\\.com$`), { out: [{ id: 5, sha: 'sha5', web_url: 'p5' }] });
    f.forge.route('glab', new RegExp(`^api projects/${path}/pipelines/5/jobs\\?per_page=100 --hostname gitlab\\.com$`), { out: [JOB('test', 'failed')] });
  };
  route('example-group%2Fexample-ingest', 'master');
  route('example-group%2Fplatform%2Fdata%2Fexample-loader', 'main');
  // The production case: the group dropped to the repository name's prefix (glab: 404 Project Not Found).
  for (const named of ['https://gitlab.com/example/example-ingest', `${INGEST}.git/`, 'git@gitlab.com:example-group/example-ingest.git', 'example-ingest', 'HTTPS://GitLab.com/Example-Group/Example-Ingest']) {
    const r = await f.check('p', named, 'test');
    assert.equal(r.code, 0, `${named}: ${r.stderr}`);
    assert.match(r.out['master-evidence'], /^https:\/\/gitlab\.com\/example-group\/example-ingest master: job test failed/, named);
  }
  for (const named of [NESTED, 'https://gitlab.com/example/example-loader', 'https://gitlab.com/example-group/example-loader']) {
    const r = await f.check('p', named, 'test');
    assert.equal(r.code, 0, `${named}: ${r.stderr}`);
    assert.match(r.out['master-evidence'], /^https:\/\/gitlab\.com\/example-group\/platform\/data\/example-loader main: job test failed/, named);
  }
  const asked = forgeCalls(f).map(c => c.split('/pipelines')[0]);
  assert.deepEqual([...new Set(asked)], ['api projects/example-group%2Fexample-ingest', 'api projects/example-group%2Fplatform%2Fdata%2Fexample-loader']);
  // A repository project.json does not list is asked as named.
  f.forge.route('glab', /pipelines\?/, { out: '404 Project Not Found', exit: 1 });
  const r = await f.check('p', 'https://gitlab.com/other-group/other', 'test');
  assert.equal(r.code, 4);
  assert.match(f.forge.log('glab').at(-1), /^api projects\/other-group%2Fother\/pipelines/);
});

test('on the harness project a project issue is the harness\'s own backlog: nothing checked (exit 2), no forge asked', async () => {
  const f = project();
  f.edit(['harness.json'], h => { h['harness-project'] = 'p'; });
  const r = await f.check('p', GITHUB, 'unit');
  assert.deepEqual([r.code, r.out['on-master']], [2, 'not-checked']);
  assert.deepEqual(forgeCalls(f), []);
});

test('a bad project fails (exit 1)', async () => {
  const f = project();
  assert.equal((await f.check('nope', GITLAB, 'unit')).code, 1);
  assert.equal((await f.check('p', GITLAB)).code, 1);
});
