// ASS-390 — the commands grouped-blocked's new steps run: ticket:recheck-block
// (Check First: the blocked step's failing check re-run before any agent),
// ticket:dependency-wait (a block that only waits for a dependency merge
// request goes back to Build's Await Sequential Merge), merge-request:create-fix
// (Repair Project's separate fix merge request), ticket:wait-on
// --merge-request and ticket:fix-landed on it (the wait on that merge
// request, its Health saying it needs approval), and ticket:fix-attempts'
// count of them. Each logs what it found and did in the variation's change
// log (work.bash blocked_log). The forge is test/support/fake-forge.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { fixture, run, AGENT } from './harness-fixture.js';
import { fakeForge } from '../support/fake-forge.js';
import { lima, git } from './vm-fixture.js';

const RUN = '77777777-7777-4777-8777-777777777777';
const APP = 'https://gitlab.com/g/app', IMAGES = 'https://gitlab.com/g/images';
const edit = (file, change) => { const json = JSON.parse(readFileSync(file, 'utf8')); change(json); writeFileSync(file, JSON.stringify(json, null, 4)); };
const write = (file, json) => { mkdirSync(join(file, '..'), { recursive: true }); writeFileSync(file, JSON.stringify(json)); };
const outcome = promise => promise.then(r => ({ code: 0, out: JSON.parse(r.stdout || 'null'), stderr: r.stderr }), e => ({ code: e.code, out: e.stdout ? JSON.parse(e.stdout) : null, stderr: e.stderr }));

// ABC-3 A of project p on engine `dev` (Plan, Build — a group running sub-build, whose check is
// `check` and Await Sequential Merge — Test, Done), blocked from build/<blockedAt>; its work folder made;
// p's repositories app and images (vm: a lima() fixture to use, its repositories kept); the Blocked run RUN holding `output`.
function setup({ check = './agent.sh ticket:set-paused {project} {ticket} {variation} false', blockedAt = 'check', output = {}, buildEngine = true, vm } = {}) {
  const f = vm ? { ...vm.f, env: vm.env } : fixture(), forge = fakeForge();
  const at = (...rest) => join(f.dir, ...rest);
  const group = (id, sequence, engine) => ({ id, sequence, 'return-to-state': id, action: { type: 'state-engine', engine }, 'exit-events': [{ condition: { 'is-done': true }, 'move-to-state': 'done' }] });
  write(at('engines', 'dev', 'state-engine.json'), { steps: [
    { id: 'blocked-for-human', sequence: 0, 'is-blocked-state': true, 'follow-return-to-state': true, action: { type: 'human' } },
    { id: 'blocked', sequence: 0, 'follow-return-to-state': true, action: { type: 'state-engine', engine: 'grouped-blocked' }, 'exit-events': [{ condition: { 'is-done': true }, 'follow-return-to-state': true }] },
    { id: 'committed', sequence: 1, action: { type: 'none' } },
    group('plan', 2, 'sub-plan'), group('build', 3, 'sub-build'), group('test', 4, 'sub-test'),
    { id: 'done', sequence: 5, 'is-done': true, action: { type: 'none' } },
  ] });
  write(at('engines', 'sub-plan', 'state-engine.json'), { steps: [{ id: 'write-plan', sequence: 1, action: { type: 'prompt', prompt: 'p' } }, { id: 'done', sequence: 2, 'is-done': true, action: { type: 'none' } }] });
  write(at('engines', 'sub-build', 'state-engine.json'), { steps: [
    { id: 'generate', sequence: 1, action: { type: 'prompt', prompt: 'generate-solution-grouped' } },
    ...(buildEngine ? [{ id: 'await-dependencies', sequence: 2, action: { type: 'script', command: './agent.sh merge-request:await-dependencies {project} {ticket} {variation}' } }] : []),
    { id: 'check', sequence: 3, action: { type: 'script', command: check } },
    { id: 'merge', sequence: 4, action: { type: 'script', command: './agent.sh merge-request:merge {project} {ticket} {variation}' } },
    { id: 'done', sequence: 5, 'is-done': true, action: { type: 'none' } },
    { id: 'blocked', sequence: 6, 'is-done': true, action: { type: 'none' } },
  ] });
  write(at('engines', 'sub-test', 'state-engine.json'), { steps: [{ id: 'test', sequence: 1, action: { type: 'prompt', prompt: 't' } }, { id: 'done', sequence: 2, 'is-done': true, action: { type: 'none' } }] });
  edit(at('projects', 'p', 'project.json'), p => { p['execution-state-engine'] = 'dev'; if (!vm) p.repositories = [{ url: APP }, { url: IMAGES }]; });
  const c = (from, to, sub) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp: '2026-11-12T09:00:00Z', 'agent-dispatch-log': [], ...(sub ? { 'sub-state-change': sub } : {}) });
  const s = (from, to) => c('build', 'build', { 'state-engine': 'sub-build', 'from-state': from, 'to-state': to });
  edit(at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => {
    Object.assign(sprint.features[0].variations[0], { 'harness-status': { state: 'blocked', 'state-engine': 'dev' },
      'state-changes': [c('committed', 'plan'), c('plan', 'build'), s(null, 'generate'), s('generate', blockedAt), s(blockedAt, 'blocked'), c('build', 'blocked')] });
  });
  const a = JSON.parse(readFileSync(at('assignments.json'), 'utf8'));
  a['transient-state-engines'].push({ id: RUN, project: 'p', 'state-engine': 'grouped-blocked', state: 'x', parent: { 'work-item': 'ABC-3', variation: 'A', 'state-engine': 'dev', state: 'blocked' }, 'is-done': false, 'structured-output': output });
  writeFileSync(at('assignments.json'), JSON.stringify(a));
  mkdirSync(at('projects', 'p', 'work', 'ABC-3'), { recursive: true });
  const env = { ...f.env, PATH: vm ? `${forge.path.split(':')[0]}:${f.env.PATH}` : forge.path };
  const agent = (...args) => run(AGENT, args, { env });
  const log = () => (existsSync(at('projects', 'p', 'work', 'ABC-3', 'change-log-A.md')) ? readFileSync(at('projects', 'p', 'work', 'ABC-3', 'change-log-A.md'), 'utf8') : '');
  const variation = () => JSON.parse(readFileSync(at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), 'utf8')).features[0].variations[0];
  const setVariation = fields => edit(at('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), sprint => Object.assign(sprint.features[0].variations[0], fields));
  return { ...f, forge, env, agent, log, variation, setVariation, at };
}

test('ASS-390 AC4: ticket:recheck-block re-runs the script step the ticket was blocked at — passing now, needs-fix false and "Passed on re-check; nothing to fix" in the change log; still failing, exit 3 with its last lines', async () => {
  const pass = setup();
  const ok = await outcome(pass.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(ok.code, 0, ok.stderr);
  assert.deepEqual(ok.out, { 'needs-fix': false, rechecked: true, 'recheck-passed': true, summary: 'Passed on re-check; nothing to fix', recheck: { at: 'build/check', command: './agent.sh ticket:set-paused p ABC-3 A false', exit: 0 } });
  assert.match(pass.log(), /^### \S+ Blocked, Check First\nPassed on re-check; nothing to fix\. Re-ran `\.\/agent\.sh ticket:set-paused p ABC-3 A false` \(the step build\/check, where it was blocked\): exit 0/m);
  const fail = setup({ check: './agent.sh ticket:set-paused {project} {ticket} Z false' });
  const still = await outcome(fail.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(still.code, 3);
  assert.deepEqual([still.out.rechecked, still.out.recheck.at, still.out.recheck.exit], [true, 'build/check', 1]);
  assert.match(still.out.recheck.output, /no ABC-3 variation Z|Z/);
  assert.match(fail.log(), /Re-checked the step build\/check: `\.\/agent\.sh ticket:set-paused p ABC-3 Z false` still fails \(exit 1\)\. On to Troubleshoot\./);
});

test('ASS-390 AC4: nothing to re-run — an agent\'s step, a command that changes something outside the ticket, one needing a run\'s value — exit 3, saying why, nothing run; a stay through Blocked for Human still finds the step that failed', async () => {
  const cases = [
    [{ blockedAt: 'generate' }, /build\/generate is no script step \(its action is prompt\)/],
    [{ blockedAt: 'merge' }, /merge-request:merge changes something outside the ticket/],
    [{ check: './agent.sh merge-request:check {project} {ticket} {variation} --only {merge-request-ids}' }, /needs \{merge-request-ids\}/],
  ];
  for (const [options, why] of cases) {
    const s = setup(options);
    const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
    assert.equal(r.code, 3, r.stderr);
    assert.equal(r.out.rechecked, false);
    assert.match(r.out['recheck-why'], why);
    assert.match(s.log(), /Not re-checked: .*On to Troubleshoot\./);
  }
  const s = setup();
  const back = (from, to) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp: '2026-11-12T10:00:00Z', 'agent-dispatch-log': [] });
  s.setVariation({ 'state-changes': [...s.variation()['state-changes'], back('blocked', 'blocked-for-human'), back('blocked-for-human', 'blocked')] });
  assert.equal((await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'))).out.recheck.at, 'build/check', 'Have AI Try Again re-checks the step that failed');
  assert.equal((await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'Z'))).code, 1);
});

// The variation's merge requests: MR 2 in app depends on MR 1 in images (Open, !12), as Await Sequential Merge waits on.
const PLANNED = [
  { id: 1, repository: IMAGES, branch: 'change/ABC-3-1', contents: 'publish the image', 'depends-on': [], status: 'Open', key: '!12', url: `${IMAGES}/-/merge_requests/12`, 'build-status': 'Pending' },
  { id: 2, repository: APP, branch: 'change/ABC-3-2', contents: 'pin the image', 'depends-on': [1], status: 'Open', key: '!7', url: `${APP}/-/merge_requests/7`, 'build-status': 'Pending' },
];

test('ASS-390 AC5: ticket:dependency-wait — Classify\'s dependency shown in the variation\'s merge requests: resume-at Build, resume-sub-at Await Sequential Merge, the feedback cleared, the change log saying so', async () => {
  for (const named of ['!12', '1', `${IMAGES}/-/merge_requests/12`, undefined]) {
    const s = setup({ blockedAt: 'check', output: { issue: 'dependency', reasoning: 'R', ...(named ? { 'dependency-merge-request': named } : {}) } });
    s.setVariation({ 'merge-request': PLANNED });
    const r = await outcome(s.agent('ticket:dependency-wait', 'p', 'ABC-3', 'A', RUN));
    assert.equal(r.code, 0, `${named}: ${r.stderr}`);
    assert.deepEqual([r.out['awaits-dependency'], r.out.dependency.key, r.out.dependency['waited-by'], r.out['resume-at'], r.out['resume-sub-at'], r.out['resume-source']], [true, '!12', 2, 'build', 'await-dependencies', 'declared'], named);
    assert.match(r.out['resume-why'], /dependency route \(ASS-390\) declares resume-at await-dependencies \(in build\)/);
    assert.deepEqual([r.out['ai-feedback-short'], r.out['ai-feedback-long']], [null, null]);
    assert.match(s.log(), /Blocked, Wait for the Dependency Merge Request\nThe block only waits for the dependency merge request !12 \(https:\/\/gitlab\.com\/g\/images, Open\), which MR 2 depends on, to merge: nothing changed; the ticket resumes at build's Await Sequential Merge/);
  }
});

test('ASS-390 AC5: ticket:dependency-wait — not shown (none waiting, the named one not among them, merged already, no Await Sequential Merge to resume at): exit 3, why as ai-feedback, for Blocked for Human', async () => {
  const cases = [
    [[], { 'dependency-merge-request': '!12' }, true, /has no merge request recorded/],
    [PLANNED.map(m => (m.id === 1 ? { ...m, status: 'Merged' } : m)), {}, true, /none of its merge requests depends on an unmerged one in another repository/],
    [PLANNED, { 'dependency-merge-request': '!99' }, true, /!99 is not one of its unmerged dependency merge requests in another repository \(!12\)/],
    [PLANNED, {}, false, /Await Sequential Merge is no step it can resume at/],
  ];
  for (const [mrs, named, buildEngine, why] of cases) {
    const s = setup({ output: { issue: 'dependency', reasoning: 'R', ...named }, buildEngine });
    s.setVariation({ 'merge-request': mrs });
    const r = await outcome(s.agent('ticket:dependency-wait', 'p', 'ABC-3', 'A', RUN));
    assert.equal(r.code, 3, r.stderr);
    assert.equal(r.out['awaits-dependency'], false);
    assert.match(r.out['dependency-why'], why);
    assert.equal(r.out['ai-feedback-short'], 'Not shown to wait only for a dependency merge request');
    assert.match(s.log(), /Classify said the block only waits for a dependency merge request to merge, but .*Handed to the operator\./);
  }
  const s = setup();
  assert.equal((await outcome(s.agent('ticket:dependency-wait', 'p', 'ABC-3', 'A', '88888888-8888-4888-8888-888888888888'))).code, 1, 'an unknown run');
});

// The forge's answers for app's fix merge request !41 on change/ABC-3-fix-1.
const fixMr = (v = {}) => ({ iid: 41, state: 'opened', draft: false, title: 'ABC-3: Rename the seed column (fix 1, unblocks ABC-3)', target_branch: 'master', has_conflicts: false, detailed_merge_status: 'mergeable', blocking_discussions_resolved: true, merge_when_pipeline_succeeds: false, head_pipeline: { status: 'success' }, web_url: `${APP}/-/merge_requests/41`, ...v });
function forgeFor(s) {
  s.forge.route('glab', /^api projects\/g%2Fapp --hostname gitlab.com$/, { out: { default_branch: 'master' } });
  s.forge.route('glab', /merge_requests\?state=opened&source_branch=change%2FABC-3-fix-1 --hostname gitlab.com$/, { out: [] });
  s.forge.route('glab', /repository\/branches\/change%2FABC-3-fix-1 --hostname gitlab.com$/, { out: {} });
  s.forge.route('glab', /repository\/compare\?from=master&to=change%2FABC-3-fix-1 --hostname gitlab.com$/, { out: { diffs: [{ new_path: 'db/seed.sql' }] } });
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests --hostname gitlab.com -X POST/, { out: { iid: 41, web_url: `${APP}/-/merge_requests/41` } });
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com$/, { out: fixMr({ draft: true, title: 'Draft: ABC-3: Rename the seed column (fix 1, unblocks ABC-3)' }) });
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com -X PUT/, { out: {} });
}
const WHY = 'The seed script still writes the column master renamed, so the ticket\'s tests cannot seed; the fix renames it there.';

test('ASS-390 AC2: merge-request:create-fix opens Repair Project\'s fix merge request on change/<KEY>-fix-<n> against the default branch — titled and described with the ticket it unblocks and why, out of draft — records it on the variation and logs it; never the ticket\'s own branch', async () => {
  const s = setup();
  forgeFor(s);
  const withStdin = (args, input) => new Promise(resolve => {
    const child = execFile(AGENT, ['merge-request:create-fix', 'p', 'ABC-3', 'A', ...args], { env: s.env }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, out: stdout ? JSON.parse(stdout) : null, stderr }));
    child.stdin.end(input);
  });
  const r = await withStdin([APP, 'change/ABC-3-fix-1', 'Rename the seed column'], WHY);
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.out, { 'fix-merge-request': `${APP}/-/merge_requests/41`, key: '!41', branch: 'change/ABC-3-fix-1', repository: APP, base: 'master', created: true });
  const all = s.forge.log('glab').join('\n'), posted = all.slice(all.indexOf('api projects/g%2Fapp/merge_requests --hostname gitlab.com -X POST'));
  assert.match(posted, /-f source_branch=change\/ABC-3-fix-1 -f target_branch=master -f title=Draft: ABC-3: Rename the seed column \(fix 1, unblocks ABC-3\) -f description=Unblocks ABC-3: /);
  assert.ok(posted.includes(`ABC-3's own branches are not changed; ABC-3 waits for this to merge.\n\n${WHY}`), posted);
  assert.ok(s.forge.log('glab').some(l => /merge_requests\/41 --hostname gitlab.com -X PUT -f title=ABC-3: Rename the seed column/.test(l)), 'taken out of draft');
  const [row] = s.variation()['fix-merge-requests'];
  assert.deepEqual({ ...row, 'opened-at': undefined }, { n: 1, repository: APP, branch: 'change/ABC-3-fix-1', base: 'master', key: '!41', url: `${APP}/-/merge_requests/41`, status: 'Open', title: 'Rename the seed column', 'opened-at': undefined });
  assert.match(s.log(), /Blocked, Repair Project\nOpened the fix merge request !41 \(https:\/\/gitlab\.com\/g\/app\/-\/merge_requests\/41\) on change\/ABC-3-fix-1 in https:\/\/gitlab\.com\/g\/app, against master: "Rename the seed column"\. ABC-3 waits for it to merge; its own branches are not changed\. Why:\nThe seed script/);
  // Refused, nothing recorded: the ticket's own branch, another project's repository, no why.
  for (const [args, input, message] of [[[APP, 'change/ABC-3-1', 'T'], WHY, /no fix branch of ABC-3 A/], [['https://gitlab.com/g/other', 'change/ABC-3-fix-2', 'T'], WHY, /not one of p's repositories/], [[APP, 'change/ABC-3-fix-2', 'T'], ' ', /no description on stdin/]]) {
    const e = await withStdin(args, input);
    assert.equal(e.code, 1, args.join(' '));
    assert.match(e.stderr, message);
  }
  assert.equal(s.variation()['fix-merge-requests'].length, 1);
  // ASS-428 AC1: the description from a file path given last, for the confined host agent; a missing or empty file opens nothing.
  const staged = s.at('why.md');
  writeFileSync(staged, '');
  assert.ok((await withStdin([APP, 'change/ABC-3-fix-2', 'T', staged], WHY)).stderr.includes(`no description on ${staged}`));
  assert.match((await withStdin([APP, 'change/ABC-3-fix-2', 'T', '/no/such/why.md'], WHY)).stderr, /merge-request:create-fix: no file \/no\/such\/why\.md: nothing opened/);
  assert.equal(s.variation()['fix-merge-requests'].length, 1);
});

test('ASS-390 AC6: ticket:wait-on --merge-request waits on a fix merge request create-fix recorded; ticket:fix-landed polls it — open: 1, the Health naming it and saying it needs approval; merged: 0, landed, the feedback cleared; closed unmerged: 3, a question for the operator', async () => {
  const s = setup();
  forgeFor(s);
  const URL = `${APP}/-/merge_requests/41`;
  s.setVariation({ 'fix-merge-requests': [{ n: 1, repository: APP, branch: 'change/ABC-3-fix-1', base: 'master', key: '!41', url: URL, status: 'Open', title: 'T', 'opened-at': '2026-11-12T10:00:00Z' }] });
  for (const bad of ['-', `${APP}/-/merge_requests/99`]) {
    const r = await outcome(s.agent('ticket:wait-on', 'p', 'ABC-3', 'A', '--merge-request', bad));
    assert.equal(r.code, 1, bad);
    assert.match(r.out['ai-feedback-short'], /No fix merge request to wait on|cannot be waited on/);
  }
  const waited = await outcome(s.agent('ticket:wait-on', 'p', 'ABC-3', 'A', '--merge-request', URL));
  assert.equal(waited.code, 0, waited.stderr);
  assert.deepEqual(s.variation()['waits-on'], { 'merge-request': URL, key: '!41', repository: APP, branch: 'change/ABC-3-fix-1' });
  assert.ok(s.variation()['wait-began']?.at);
  assert.match(s.log(), /Blocked, Wait on the Fix Merge Request\nWaits for the fix merge request !41/);
  const landed = () => outcome(s.agent('ticket:fix-landed', 'p', 'ABC-3', 'A'));
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com$/, { out: fixMr() });
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41\/approvals --hostname gitlab.com$/, { out: { approvals_left: 1 } });
  const open = await landed();
  assert.equal(open.code, 1, open.stderr);
  assert.deepEqual([open.out.status, open.out.landed], ['Open', false]);
  assert.equal(s.variation()['ai-feedback-short'], 'Waits on fix MR !41 in g/app: needs approval');
  assert.match(s.variation()['ai-feedback-long'], /fix merge request !41 \(https:\/\/gitlab\.com\/g\/app\/-\/merge_requests\/41\) to unblock ABC-3.*needs a person's approval to merge \(now: 1 approval\)/);
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com$/, { out: fixMr({ state: 'merged', merged_at: '2026-11-12T11:00:00Z' }) });
  const merged = await landed();
  assert.equal(merged.code, 0, merged.stderr);
  assert.deepEqual(merged.out, { 'waits-on': s.variation()['waits-on'], status: 'Merged', landed: true, 'fix-merge-request': URL, 'ai-feedback-short': null, 'ai-feedback-long': null });
  assert.equal(s.variation()['fix-merge-requests'][0].status, 'Merged');
  assert.match(s.log(), /Blocked, Await the Fix Merge Request\nThe fix merge request !41 \(.*\) merged: ABC-3 resumes\./);
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com$/, { out: fixMr({ state: 'closed' }) });
  const closed = await landed();
  assert.equal(closed.code, 3);
  assert.equal(closed.out['ai-feedback-short'], 'Fix MR !41 in g/app was closed unmerged');
  assert.match(closed.out['ai-feedback-long'], /closed without merging\. Reopen and merge it, or fix the block another way/);
  s.forge.route('glab', /^api projects\/g%2Fapp\/merge_requests\/41 --hostname gitlab.com$/, { exit: 1 });
  assert.equal((await landed()).code, 1, 'a forge that cannot be read: still waiting');
});

test('ASS-390: ticket:fix-attempts counts a fix merge request\'s wait, and the passes on re-check and dependency waits in a row, toward the budget of 3, saying which', async () => {
  const s = setup();
  const top = (from, to) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to });
  const sub = (from, to) => ({ ...top('blocked', 'blocked'), 'sub-state-change': { 'state-engine': 'grouped-blocked', 'from-state': from, 'to-state': to } });
  const stay = [top('build', 'blocked'), sub(null, 'count-attempts')];
  const attempts = () => outcome(s.agent('ticket:fix-attempts', 'p', 'ABC-3', 'A'));
  const rechecked = { 'needs-fix': false, rechecked: true, 'recheck-passed': true, 'ended-at': 'done' }, waited = { 'awaits-dependency': true, 'ended-at': 'done' }, human = { 'ended-at': 'blocked-for-human' };
  s.setVariation({ 'state-changes': [...stay, sub('wait-on-fix-merge-request', 'await-fix-merge-request')], blocks: [] });
  assert.deepEqual((await attempts()).out, { 'fix-attempts': 1 });
  s.setVariation({ 'state-changes': stay, blocks: [human, rechecked, waited] });
  assert.deepEqual((await attempts()).out, { 'fix-attempts': 2, 'passed-on-recheck': 1, 'dependency-waits': 1 });
  s.setVariation({ 'state-changes': stay, blocks: [rechecked, rechecked, rechecked] });
  const three = await attempts();
  assert.equal(three.code, 3);
  assert.deepEqual([three.out['fix-attempts'], three.out['passed-on-recheck'], three.out['ai-feedback-short']], [3, 3, '3 fix attempts failed']);
  assert.match(three.out['ai-feedback-long'], /^The blocked step passed on re-check 3 times and failed again \(Check First, ASS-390\), and the block came back\. Read them and change-log-A\.md/);
  s.setVariation({ 'state-changes': stay, blocks: [{ 'needs-fix': false, 'ended-at': 'done' }, { 'needs-fix': false, rechecked: true, 'ended-at': 'done' }] });
  assert.deepEqual((await attempts()).out, { 'fix-attempts': 0 }, 'nothing wrong found by Troubleshoot is no attempt, as before — after a re-check that failed too');
});

// ASS-474: ABC-3 A blocked from a sub-build loop — generate → refresh → check, check failing and sending it back
// to generate — whose last round's refresh passed and moved on into check, already visited its max-visits (2)
// times, so control sent it to blocked instead: the step it was blocked at (refresh) passes on re-check.
// `rounds` how many times check was reached (2: the loop ran out; 1: no loop, refresh's own failure).
function loopSetup({ rounds = 2, check = './agent.sh ticket:set-paused {project} {ticket} Z false' } = {}) {
  const s = setup();
  const passing = './agent.sh ticket:set-paused {project} {ticket} {variation} false';
  write(s.at('engines', 'sub-build', 'state-engine.json'), { steps: [
    { id: 'generate', sequence: 1, 'max-visits': 5, 'on-max-visits': 'blocked', action: { type: 'prompt', prompt: 'generate-solution-grouped' }, 'exit-events': [{ condition: { 'turn-complete': true }, 'move-to-state': 'refresh' }] },
    { id: 'refresh', sequence: 2, action: { type: 'script', command: passing }, 'exit-events': [{ condition: { 'exit-code': 0 }, 'move-to-state': 'check' }, { condition: { not: { 'exit-code': 0 } }, 'move-to-state': 'blocked' }] },
    { id: 'check', sequence: 3, 'max-visits': 2, 'on-max-visits': 'blocked', action: { type: 'script', command: check }, 'exit-events': [{ condition: { 'exit-code': 0 }, 'move-to-state': 'done' }, { condition: { not: { 'exit-code': 0 } }, 'move-to-state': 'generate' }] },
    { id: 'done', sequence: 4, 'is-done': true, action: { type: 'none' } },
    { id: 'blocked', sequence: 5, 'is-done': true, action: { type: 'none' } },
  ] });
  const c = (from, to, sub) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp: '2026-11-12T09:00:00Z', 'agent-dispatch-log': [], ...(sub ? { 'sub-state-change': sub } : {}) });
  const sb = (from, to) => c('build', 'build', { 'state-engine': 'sub-build', 'from-state': from, 'to-state': to });
  const round = [sb('generate', 'refresh'), sb('refresh', 'check'), sb('check', 'generate')];
  s.setVariation({ 'state-changes': [c('committed', 'plan'), c('plan', 'build'), sb(null, 'generate'),
    ...Array.from({ length: rounds }, () => round).flat(), sb('generate', 'refresh'), sb('refresh', 'blocked'), c('build', 'blocked')] });
  return s;
}

test('ASS-474 AC2: a block that is a loop which ran out of visits is not resumed though the step it was blocked at passes on re-check: the step that kept failing is re-run, exit 3 (on to Troubleshoot), the loop named in its output and the change log', async () => {
  const s = loopSetup();
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 3, r.stderr);
  assert.equal(r.out['recheck-passed'], undefined, 'no pass on re-check: it is no fix attempt\'s pass');
  assert.equal(r.out['needs-fix'], undefined);
  assert.deepEqual(r.out.loop, { 'ran-out': 'build/check', visits: 2, 'max-visits': 2, steps: ['build/generate', 'build/refresh', 'build/check'], 'failing-step': 'build/check', 'sent-back': 2, 'sent-back-to': 'build/generate' });
  assert.equal(r.out.summary, 'A loop: build/check ran out of visits; build/check kept failing');
  assert.deepEqual([r.out.rechecked, r.out.recheck.at, r.out.recheck.command, r.out.recheck.exit], [true, 'build/check', './agent.sh ticket:set-paused p ABC-3 Z false', 1]);
  assert.match(r.out.recheck.output, /Z/);
  assert.match(s.log(), /### \S+ Blocked, Check First\nNot resumed: a loop\. build\/check ran out of visits \(2 of 2\) going round build\/generate → build\/refresh → build\/check, build\/check sending it back to build\/generate 2 times\. Re-running the step it was blocked at \(build\/refresh\) is no check: the block is the loop's, not that step's\. Re-ran `\.\/agent\.sh ticket:set-paused p ABC-3 Z false` \(the step that kept failing, build\/check\): it still fails \(exit 1\)\. On to Troubleshoot\./);
  assert.doesNotMatch(s.log(), /Passed on re-check/);
  // The failing step passing now is still no resume from Check First: Troubleshoot tells whether the cause has gone.
  const now = loopSetup({ check: './agent.sh ticket:set-paused {project} {ticket} {variation} false' });
  const p = await outcome(now.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(p.code, 3, p.stderr);
  assert.equal(p.out.recheck.exit, 0);
  assert.equal(p.out['recheck-passed'], undefined);
  assert.match(now.log(), /exit 0 now — it may pass only here, or the cause may have cleared; Troubleshoot tells which\. On to Troubleshoot\./);
  // Verifying a repair (vm:image-recheck: RECHECK_LOOP_PASS), the failing step passing is the proof: exit 0.
  const repaired = await outcome(run(AGENT, ['ticket:recheck-block', 'p', 'ABC-3', 'A'], { env: { ...now.env, RECHECK_LOOP_PASS: '1' } }));
  assert.equal(repaired.code, 0, repaired.stderr);
  assert.deepEqual([repaired.out['recheck-passed'], repaired.out.recheck.at, repaired.out.loop['failing-step']], [true, 'build/check', 'build/check']);
});

test('ASS-474: no loop — the step reached never ran out of visits — re-checks the step it was blocked at as before; a loop whose failing step is no check (an agent\'s) says why, nothing run, exit 3', async () => {
  const s = loopSetup({ rounds: 1 });
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.out.recheck.at, 'build/refresh');
  assert.equal(r.out.loop, undefined);
  // The loop's failing step an agent's: generate sends it back to itself (generate → generate) each round, check never reached.
  const t = loopSetup();
  edit(t.at('engines', 'sub-build', 'state-engine.json'), e => { e.steps[0]['exit-events'] = [{ condition: { 'turn-complete': true }, 'move-to-state': 'refresh' }, { condition: { 'turn-complete': false }, 'move-to-state': 'generate' }]; });
  const c = (from, to, sub) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp: '2026-11-12T09:00:00Z', 'agent-dispatch-log': [], ...(sub ? { 'sub-state-change': sub } : {}) });
  const sb = (from, to) => c('build', 'build', { 'state-engine': 'sub-build', 'from-state': from, 'to-state': to });
  t.setVariation({ 'state-changes': [c('plan', 'build'), sb(null, 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'blocked'), c('build', 'blocked')] });
  const why = await outcome(t.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(why.code, 3, why.stderr);
  assert.equal(why.out.rechecked, false);
  assert.deepEqual([why.out.loop['ran-out'], why.out.loop['failing-step']], ['build/generate', 'build/generate']);
  assert.match(why.out['recheck-why'], /build\/generate is no script step/);
  assert.match(t.log(), /Not resumed: a loop\. build\/generate ran out of visits \(5 of 5\).*The step that kept failing is not re-checked: .*On to Troubleshoot\./);
});

// An agent's step that loops on its own exit check (Generate Automated Tests: turn complete and
// automated-tests:verify-exist-and-runnable failing sends it back to itself) has that check re-run by Check First, so its
// error reaches the change log and Troubleshoot: control ran it as a script-succeeds condition and kept only its yes or no.
test('a loop whose failing step is an agent\'s looping on its script-succeeds exit check re-runs that check for its output, exit 3 on to Troubleshoot; two different checks are none to re-run', async () => {
  const s = loopSetup();
  const failingCheck = './agent.sh ticket:set-paused {project} {ticket} Z false';
  const exits = check => [
    { condition: { all: [{ 'turn-complete': true }, { 'script-succeeds': check }] }, 'move-to-state': 'refresh' },
    { condition: { all: [{ 'turn-complete': true }, { not: { 'script-succeeds': check } }] }, 'move-to-state': 'generate' },
  ];
  edit(s.at('engines', 'sub-build', 'state-engine.json'), e => { e.steps[0]['exit-events'] = exits(failingCheck); });
  const c = (from, to, sub) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to, timestamp: '2026-11-12T09:00:00Z', 'agent-dispatch-log': [], ...(sub ? { 'sub-state-change': sub } : {}) });
  const sb = (from, to) => c('build', 'build', { 'state-engine': 'sub-build', 'from-state': from, 'to-state': to });
  const looped = [c('plan', 'build'), sb(null, 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'generate'), sb('generate', 'blocked'), c('build', 'blocked')];
  s.setVariation({ 'state-changes': looped });
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 3, r.stderr);
  assert.deepEqual([r.out.loop['failing-step'], r.out.rechecked, r.out.recheck.at, r.out.recheck.command, r.out.recheck.exit], ['build/generate', true, 'build/generate', './agent.sh ticket:set-paused p ABC-3 Z false', 1]);
  assert.match(r.out.recheck.output, /Z/, 'the check\'s own error, for Troubleshoot');
  assert.match(s.log(), /Re-ran `\.\/agent\.sh ticket:set-paused p ABC-3 Z false` \(the step that kept failing, build\/generate\): it still fails \(exit 1\)\. On to Troubleshoot\. Its last lines:/);
  // Two different checks: which one failed is not known, so none is re-run.
  edit(s.at('engines', 'sub-build', 'state-engine.json'), e => { e.steps[0]['exit-events'] = [...exits(failingCheck).slice(0, 1), ...exits('./agent.sh ticket:set-paused {project} {ticket} {variation} false').slice(1)]; });
  const two = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(two.code, 3, two.stderr);
  assert.equal(two.out.rechecked, false);
  assert.match(two.out['recheck-why'], /more than one check/);
});

test('ASS-474: ticket:fix-attempts counts a loop Troubleshoot found nothing to fix in (resumed) as an attempt, so a loop reaches the operator after 3, saying so; the block history names the loop', async () => {
  const s = setup();
  const top = (from, to) => ({ 'state-engine': 'dev', 'from-state': from, 'to-state': to });
  const stay = [top('build', 'blocked'), { ...top('blocked', 'blocked'), 'sub-state-change': { 'state-engine': 'grouped-blocked', 'from-state': null, 'to-state': 'count-attempts' } }];
  const loop = { 'ran-out': 'build/check', visits: 3, 'max-visits': 3, steps: ['build/generate', 'build/check'], 'failing-step': 'build/check', 'sent-back': 3, 'sent-back-to': 'build/generate' };
  const looped = { 'needs-fix': false, rechecked: true, loop, summary: 'A loop: build/check ran out of visits; build/check kept failing', 'ended-at': 'done' };
  const attempts = () => outcome(s.agent('ticket:fix-attempts', 'p', 'ABC-3', 'A'));
  s.setVariation({ 'state-changes': stay, blocks: [looped] });
  assert.deepEqual((await attempts()).out, { 'fix-attempts': 1, loops: 1 });
  s.setVariation({ 'state-changes': stay, blocks: [looped, looped, looped] });
  const three = await attempts();
  assert.equal(three.code, 3);
  assert.deepEqual([three.out['fix-attempts'], three.out.loops], [3, 3]);
  assert.match(three.out['ai-feedback-long'], /^It ran out of visits in a loop 3 times, Troubleshoot finding nothing to fix, and was resumed \(ASS-474/);
  // A loop that ended in a fix landing is no failed attempt: the count stops there, as for any other.
  s.setVariation({ 'state-changes': stay, blocks: [{ ...looped, 'needs-fix': true, key: 'H-1' }] });
  assert.deepEqual((await attempts()).out, { 'fix-attempts': 0 });
  const { blockHistory } = await import('../../src/control/facts.js');
  assert.match(blockHistory({ blocks: [looped] }), /A loop: build\/check ran out of visits, build\/check sending it back each time\. .*Ended: nothing wrong found, resumed — blocked again\./);
});

// ASS-487: blocked at Automated Testing, a VM's repositories left on main (as
// vm:step-end leaves them): Check First moves them to the ticket's branches
// (vm:step-start) before re-running automated-tests:verify-success — in
// vm+workstation mode, on a Lima VM. The recorded test logs the branch it ran
// on, and passes only on change/ABC-3-1.
function blockedInVm({ mode = 'vm+workstation', machine, running = true } = {}) {
  const l = lima();
  if (running) l.v.instance('abc-3-a', 'Running');
  l.mount();
  const s = setup({ check: './agent.sh automated-tests:verify-success {project} {ticket} {variation}', blockedAt: 'check', vm: l });
  edit(s.at('projects', 'p', 'project.json'), p => {
    p['dev-environments'] = { mode, ...(mode === 'vm' ? {} : { workstations: [{ id: 'ada-dev', 'gcp-project': 'example-gcp-project', region: 'us-central1', cluster: 'example-workstations', config: 'example-config' }] }) };
  });
  s.setVariation({ vm: { name: 'abc-3-a', ip: '192.168.64.9', 'created-at': '2026-10-19T00:00:00Z' }, ...(machine ? { workstation: machine } : {}),
    'merge-request': [{ id: 1, repository: 'https://github.com/o/harness', branch: 'change/ABC-3-1', status: 'Open' }] });
  const ran = join(l.v.dir, 'ran.log');
  writeFileSync(s.at('projects', 'p', 'work', 'ABC-3', 'automated-tests-A.json'), JSON.stringify([{ list: 'echo t',
    run: `cd harness && b="$(git rev-parse --abbrev-ref HEAD)" && echo "$b" >> ${ran} && [ "$b" = change/ABC-3-1 ]` }]));
  const repo = l.vmFile('repos', 'harness');
  return { ...s, l, repo, on: () => git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), ran: () => (existsSync(ran) ? readFileSync(ran, 'utf8').trim().split('\n') : []) };
}

test('ASS-487 AC3: ticket:recheck-block in vm+workstation mode runs vm:step-start — the VM\'s repository on the ticket\'s branch — before automated-tests:verify-success, which passes there', async () => {
  const s = blockedInVm();
  assert.equal(s.on(), 'main');
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 0, `${r.stderr}\n${JSON.stringify(r.out)}`);
  assert.equal(r.out['recheck-passed'], true);
  assert.equal(r.out.recheck.command, './agent.sh automated-tests:verify-success p ABC-3 A');
  assert.deepEqual(s.ran()[0], 'change/ABC-3-1');                            // the test's first run already on the branch: step-start ran first
  assert.equal(s.on(), 'change/ABC-3-1');
});

test('ASS-487 AC3: in plain vm mode ticket:recheck-block runs no vm:step-start — the VM\'s repository stays where it was', async () => {
  const s = blockedInVm({ mode: 'vm' });
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 3);
  assert.equal(s.ran()[0], 'main');
  assert.equal(s.on(), 'main');
  assert.doesNotMatch(r.out.recheck.output, /vm:step-start/);
});

test('ASS-487 AC3: vm:step-start failing (the VM not running) is a failed re-check — exit 3, its error in the output — never resumed, the test never run', async () => {
  const s = blockedInVm({ running: false });
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 3);
  assert.equal(r.out['recheck-passed'], undefined);
  assert.match(r.out.recheck.output, /vm:step-start/);
  assert.deepEqual(s.ran(), []);
});

test('ASS-487 AC3: a variation recorded on a workstation (workstation:…) gets no vm:step-start from ticket:recheck-block', async () => {
  const s = blockedInVm({ machine: { name: 'ada-dev', project: 'p', folder: '/home/me/ABC-3-A' } });   // machine.bash: workstation:p:ada-dev:/home/me/ABC-3-A
  const r = await outcome(s.agent('ticket:recheck-block', 'p', 'ABC-3', 'A'));
  assert.equal(r.code, 3);
  assert.doesNotMatch(r.out.recheck.output, /vm:step-start/);
  assert.equal(s.on(), 'main');
});
