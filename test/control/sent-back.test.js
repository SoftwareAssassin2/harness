// Why Generate Solution was sent back (src/control/sent-back.js): the
// extractors over the work files each sending step leaves, shaped as the
// real ones are (ci-checks:verify, automated-tests:verify-success,
// merge-request:check-numbered-files, the review prompts) but synthetic; who
// sent it, from a run's state changes; the {sent-back} text and control's
// sent-back= argument (dispatch.js sentBackArgs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkFailures, numberedFailures, reviewFindings, failureOf, sentBackBy, sentBackText, failing, SENT_BACK_LIMIT } from '../../src/control/sent-back.js';
import { sentBackArgs } from '../../src/control/dispatch.js';

const E = '\x1b';
// As ci-checks-results-<var>.md: passing checks first, the failing one's output long, its master run after it.
const CI = [
  '# CI check results — ABC-5 A, 2026-12-03T05:11:21Z', '',
  'Brought up to date with the base first (ASS-509):', '- app change/ABC-5-2: merged — merged origin/master into change/ABC-5-2 and pushed it', '',
  'CI_CHECK_BASE for infra: 40eb57cb (the merge base of master and origin/master)', '',
  '## ✓ infra: static-policy-gate (exit 0)', '', '`static-policy-gate`', '', '```', 'All static policies passed.', '```',
  '## ✓ app: secret-scan-mr (exit 0)', '', '```', 'no leaks', '```',
  '## ✗ app: validate-mr (clusters:lint) (exit 1)', '', 'New failure: the command exits 1, and 0 on master', '',
  '`bash clusters/check-kcc.sh && bash clusters/lint.sh`', '', '(the last 200 of 501 lines)', '```',
  ...Array.from({ length: 150 }, (_, i) => `${E}[0;32m[INFO]${E}[0m Validating: /repos/app/clusters/review/thing-${i}`),
  `${E}[32m12 tests, 12 passed, 0 warnings, 0 failures, 0 exceptions${E}[0m`,
  'Summary: 6 resources found in 1 file - Valid: 6, Invalid: 0, Errors: 0, Skipped: 0',
  '#24 [pgtap] exporting to image',
  `${E}[31mFAIL${E}[0m - - main - CronJob 'ns/export' is in \`ns\` and has no trace coverage`,
  '', `${E}[31m30228 tests, 30226 passed, 1 warning, 1 failure, 0 exceptions${E}[0m`, '```',
  '### On master (exit 0; origin/master at 6f6181bb, fetched for this check)', '', '```', 'FAIL - something only master says', '```', ''].join('\n');

// As automated-test-results-<var>.md: a failing command with its new failures listed, a re-run, a passing one.
const TESTS = [
  '# Automated test results — ABC-5 A, 2026-11-17T01:59:00Z', '',
  '## ✗ cd shop/apps/db-e2e && PGTAP_FILES=488_primary.sql bash ../../scripts/e2e.sh --up api-db --run pgtap (exit 1)', '',
  'New failures, failing again on a re-run:', '- /tests/488_primary.sql: account: _primary_total is the reported one', '',
  '```', 'ok 1 - setup', 'not ok 18 - account: recompute stores the new total', '# Failed test 18: "account: recompute"', 'postgres-1 | LOG: background worker exited with exit code 1', '```',
  '### Re-run (exit 1)', '', '```', 'not ok 18 - again', '```',
  '## ✓ cd app && go test ./... (exit 0)', '', '```', 'ok  app 0.005s', '```', ''].join('\n');

// As numbered-files-check-<var>.md.
const NUMBERED = [
  '# Numbered files check — ABC-5 A, 2026-12-03T03:19:06Z', '',
  '## ✗ 1 numbered file(s) collide: renumber each (git mv, and every reference to it, the recorded automated tests included), then push', '',
  '- app !12 (change/ABC-5-1): db/migrations/V0042__accounts.sql → db/migrations/V0045__accounts.sql — flyway at or below the target\'s highest (0044); free number 45 from the target', ''].join('\n');
const NUMBERED_OK = '# Numbered files check — ABC-5 A, 2026-12-03T05:17:49Z\n\n## ✓ 1 numbered file(s) the ticket\'s merge requests add: none collides with its target branch or another open merge request\n';

// As code-review-<var>.md: findings, then what is for the merge request.
const REVIEW = [
  '# Code review ABC-5 A — MR !1613 (head 1ec770b7)', '',
  '## Findings', '### F1 — MR 1 (!1613) `docs/spec.md:12` cites the wrong section', 'Cite 3795, not 3799.',
  '### F2 — MR 1 (!1613) `attachment_number` key undocumented', '',
  '## For the merge request description', '- Status stays Proposed; merge after the owner agrees.', '',
  '## AC mapping', '- AC4: not met (F1)', ''].join('\n');

test('sent-back: a failure line is one reporting a failure, never a summary of zero failures', () => {
  for (const l of ['FAIL - - main - x', 'not ok 3 - y', '30 tests, 29 passed, 1 failure', 'Error: boom', 'panic: nil map', '✗ lint']) assert.ok(failing(l), l);
  for (const l of ['12 tests, 12 passed, 0 warnings, 0 failures, 0 exceptions', 'Valid: 6, Invalid: 0, Errors: 0, Skipped: 0', 'ok 1 - setup', 'All static policies passed.']) assert.ok(!failing(l), l);
});

test('sent-back: ci-checks — each ✗ check, its lead lines and its last failing lines, colour codes out; the passing checks and its master run left out', () => {
  const text = checkFailures(CI);
  assert.match(text, /^- ✗ app: validate-mr \(clusters:lint\) \(exit 1\)$/m);
  assert.match(text, /New failure: the command exits 1, and 0 on master/);
  assert.match(text, /bash clusters\/lint\.sh/);
  assert.match(text, /FAIL - - main - CronJob 'ns\/export' is in `ns` and has no trace coverage/);
  assert.match(text, /30228 tests, 30226 passed, 1 warning, 1 failure, 0 exceptions/);
  assert.doesNotMatch(text, /static-policy-gate|secret-scan|Validating|12 passed|Errors: 0|only master says|the last 200|\x1b/);
  assert.ok(text.length < 1000, String(text.length));
  // None failed, one that could not run is shown; neither, nothing.
  assert.match(checkFailures('# CI\n\n## ⚠ app: could not run its 2 check(s): no VM\n'), /⚠ app: could not run/);
  assert.equal(checkFailures('# CI\n\n## ✓ a (exit 0)\n'), '');
});

test('sent-back: automated tests — the failing command, its new failures, its failing output; its re-run and the passing ones left out', () => {
  const text = checkFailures(TESTS);
  assert.match(text, /^- ✗ cd shop\/apps\/db-e2e/m);
  assert.match(text, /New failures, failing again on a re-run:/);
  assert.match(text, /_primary_total is the reported one/);
  assert.match(text, /not ok 18 - account/);
  assert.doesNotMatch(text, /- again|go test|ok 1 - setup|exit code 1/);
});

test('sent-back: numbered files — each file to renumber and its new name; a passing check, nothing', () => {
  assert.match(numberedFailures(NUMBERED), /V0042__accounts\.sql → db\/migrations\/V0045__accounts\.sql/);
  assert.match(numberedFailures(NUMBERED), /^- ✗ 1 numbered file\(s\) collide/);
  assert.equal(numberedFailures(NUMBERED_OK), '');
});

test('sent-back: a review — its findings as written, not what is for the merge request description', () => {
  const text = reviewFindings(REVIEW);
  assert.match(text, /F1 — MR 1 \(!1613\) `docs\/spec\.md:12` cites the wrong section/);
  assert.match(text, /F2/);
  assert.match(text, /AC4: not met/);
  assert.doesNotMatch(text, /Status stays Proposed/);
});

test('sent-back: failureOf reads the sending step\'s file, says so when it is missing or holds nothing, and bounds what it gives', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sent-back-'));
  writeFileSync(join(dir, 'ci-checks-results-A.md'), CI);
  writeFileSync(join(dir, 'code-review-A.md'), REVIEW);
  writeFileSync(join(dir, 'numbered-files-check-B.md'), NUMBERED_OK);
  const ci = failureOf(dir, 'A', 'ci-checks');
  assert.equal(ci.name, 'CI Checks');
  assert.match(ci.failure, /^CI checks failing \(ci-checks-results-A\.md\):\n- ✗ app: validate-mr/);
  assert.match(failureOf(dir, 'A', 'code-review').failure, /^not approved \(is-approved: false\); its findings \(code-review-A\.md\):\n# Code review/);
  assert.equal(failureOf(dir, 'A', 'automated-testing').failure, 'automated tests failing: see automated-test-results-A.md (not found)');
  assert.equal(failureOf(dir, 'B', 'check-numbered-files').failure, 'numbered files to renumber: see numbered-files-check-B.md (no failure could be read from it)');
  assert.match(failureOf(dir, 'A', 'await-dependencies').failure, /never created/);
  assert.equal(failureOf(dir, 'A', 'generate-automated-tests'), null);
  writeFileSync(join(dir, 'security-review-A.md'), `# Security review\n\n${'- finding that goes on and on\n'.repeat(400)}`);
  const long = failureOf(dir, 'A', 'security-review').failure;
  assert.ok(long.length <= SENT_BACK_LIMIT, String(long.length));
  assert.match(long, /… \(cut; the rest in security-review-A\.md\)$/);
});

const change = (from, to) => ({ 'from-state': from, 'to-state': to, timestamp: '2026-12-04T10:00:00Z' });
const FIRST = [change(null, 'refresh-repositories'), change('refresh-repositories', 'generate-automated-tests'), change('generate-automated-tests', 'generate-solution')];
const BACK = [...FIRST, change('generate-solution', 'check-solution-change'), change('check-solution-change', 'await-dependencies'), change('await-dependencies', 'ci-checks'),
  change('ci-checks', 'note-send-back'), change('note-send-back', 'generate-solution')];

test('sent-back: who sent Generate Solution back — through Note the Send-Back the step before it, else the step it came from; a first entry none', () => {
  assert.equal(sentBackBy(FIRST), 'generate-automated-tests');
  assert.equal(sentBackBy(BACK), 'ci-checks');
  assert.equal(sentBackBy([change(null, 'generate-solution')]), undefined, 'a run started at Generate Solution (start-sub-engine-at)');
  assert.equal(sentBackBy([...FIRST, change('generate-solution', 'await-dependencies'), change('await-dependencies', 'generate-solution')]), 'await-dependencies');
  assert.equal(sentBackBy([...FIRST, change('generate-solution', 'await-dependencies'), change('await-dependencies', 'code-review'), change('code-review', 'generate-solution')]), 'code-review', 'v2-build: straight back');
  assert.equal(sentBackBy([]), undefined);
});

test('sent-back: the {sent-back} text — empty on a first entry; else who, the failure and what to do, between blank lines', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sent-back-'));
  writeFileSync(join(dir, 'ci-checks-results-A.md'), CI);
  assert.equal(sentBackText(dir, 'A', FIRST), '');
  const text = sentBackText(dir, 'A', BACK);
  assert.match(text, /^\nYou were sent back by CI Checks \(ci-checks\): CI checks failing \(ci-checks-results-A\.md\):\n- ✗ app: validate-mr/);
  assert.match(text, /\nFix this first\. Finishing with no change sends the ticket round again; a no-change finish is allowed only when you show the failure is not this ticket's code, and you then write why in the change log\.\n$/);
});

test('sent-back: control passes sent-back= to a run\'s Generate Solution sent back, none on its first entry or at another step', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sent-back-'));
  const work = join(dir, 'p', 'work', 'ABC-5');
  mkdirp(work);
  writeFileSync(join(work, 'code-review-A.md'), REVIEW);
  const ctx = { paths: { projects: dir }, log: () => {} };
  const step = { id: 'generate-solution', action: { type: 'prompt', prompt: 'generate-solution-grouped' } };
  const context = { workItem: 'ABC-5', variation: 'A' };
  const reviewed = { project: 'p', 'state-changes': [...FIRST, change('generate-solution', 'code-review'), change('code-review', 'note-send-back'), change('note-send-back', 'generate-solution')] };
  const [arg, ...rest] = sentBackArgs(ctx, reviewed, step, context);
  assert.deepEqual(rest, []);
  assert.match(arg, /^sent-back=\nYou were sent back by Code Review \(code-review\): not approved \(is-approved: false\)/);
  assert.match(arg, /cites the wrong section/);
  assert.deepEqual(sentBackArgs(ctx, { project: 'p', 'state-changes': FIRST }, step, context), []);
  assert.deepEqual(sentBackArgs(ctx, reviewed, { id: 'code-review', action: { prompt: 'code-review-grouped' } }, context), []);
  assert.deepEqual(sentBackArgs(ctx, reviewed, step, { workItem: undefined }), []);
});

function mkdirp(dir) { mkdirSync(dir, { recursive: true }); }
