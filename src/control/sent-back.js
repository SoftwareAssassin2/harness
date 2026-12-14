// Why Generate Solution was sent back (grouped-build, v2-build): the step
// that sent it and the failure itself, read from the file that step left in
// the ticket's work folder — for the {sent-back} placeholder of
// generate-solution-grouped (dispatch.js) and for the no-op send-back guard
// (merge-request:solution-heads, through src/agent-cli/merge-request/sent-back.js).
//
// Before, the move back carried no cause: the agent read "every planned
// merge request pushed and recorded" as done, logged "No code change" and the
// ticket went round again until a max-visits cap sent it to Blocked
// (a failing CI check buried hundreds of lines into
// ci-checks-results-<var>.md; code review's open findings, its
// is-approved: false never shown).
//
// Pure but for reading the one file: never throws. Each extractor is
// defensive — a file it can find nothing in gives "see <file>", one missing
// says so — and the whole is cut to SENT_BACK_LIMIT characters.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const SENT_BACK_LIMIT = 4000;
const PER_CHECK = 2000, LINE = 300, LINES = 12, LEAD = 8;

// The step grouped-build passes a send-back through on its way back to
// Generate Solution (records the merge requests' heads for the guard).
export const NOTE_SEND_BACK = 'note-send-back';

// ANSI colour codes (the escape itself, or the bare "[31m" left of one).
const ANSI = /\x1b?\[[0-9;]*m/g;
const clean = line => line.replace(ANSI, '').replace(/\r/g, '').trimEnd();
const cut = (line, n = LINE) => (line.length > n ? `${line.slice(0, n - 1)}…` : line);

// sections(text) — the markdown's headings outside code fences, each with the
// lines under it up to the next heading: [{ level, title, lines }]; lines
// before the first heading are a section of level 0.
export function sections(text) {
  const out = [{ level: 0, title: '', lines: [] }];
  let fenced = false;
  for (const raw of String(text ?? '').split('\n')) {
    const line = clean(raw);
    if (/^\s*```/.test(line)) { fenced = !fenced; out.at(-1).lines.push(line); continue; }
    const h = !fenced && /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) out.push({ level: h[1].length, title: h[2].trim(), lines: [] });
    else out.at(-1).lines.push(line);
  }
  return out;
}

// A line that reports a failure: a failing test, an error, a FAIL — not a
// summary whose every failure count is 0 ("12 tests, 0 failures", "Errors: 0").
const FAILING = /\b(fail(s|ed|ure|ures|ing)?|errors?|panic(ked)?|not ok|exceptions?|assert(ion)?(error)?)\b|✗|✕|×/i;
const ZERO = /\b0 (fail(s|ed|ures?|ing)?|errors?|exceptions?)\b|\b(fail(s|ed|ures?)?|errors?|exceptions?|invalid):? 0\b/gi;
export const failing = line => FAILING.test(line) && FAILING.test(line.replace(ZERO, ''));

// checkFailures(text) — ci-checks-results-<var>.md and
// automated-test-results-<var>.md (one run per file, ci-checks:verify and
// automated-tests:verify-success): each "## ✗ <check> (exit n)" — none, each
// "## ⚠" one that could not run — with the lines its section opens with
// ("New failure: …", the command) and the last failing lines of its output;
// its "### On master" and "### Re-run" parts are left out. '' when none.
export function checkFailures(text) {
  const all = sections(text).filter(s => s.level === 2);
  const failed = all.filter(s => s.title.startsWith('✗'));
  const picked = failed.length ? failed : all.filter(s => s.title.startsWith('⚠'));
  return picked.map(s => {
    const fence = s.lines.findIndex(l => /^\s*```/.test(l));
    const lead = (fence < 0 ? s.lines : s.lines.slice(0, fence)).filter(l => l.trim() && !/^\(the last \d+ of \d+ lines\)$/.test(l.trim())).slice(0, LEAD).map(l => cut(l.trim()));
    const output = fence < 0 ? [] : s.lines.slice(fence).filter(l => !/^\s*```/.test(l) && failing(l));
    const shown = output.slice(-LINES).map(l => `  ${cut(l.trim())}`);
    const body = [`- ${s.title}`, ...lead.map(l => `  ${l}`), ...(shown.length ? ['  failing output:', ...shown] : [])].join('\n');
    return body.length > PER_CHECK ? `${body.slice(0, PER_CHECK - 1)}…` : body;
  }).join('\n');
}

// numberedFailures(text) — numbered-files-check-<var>.md
// (merge-request:check-numbered-files): its "## ✗ n numbered file(s)
// collide" heading and each file to renumber under it ("- <repo> <MR>
// (<branch>): <file> → <rename-to> — …"); its "## ⚠ Could not check" when
// that is all there is. '' when neither.
export function numberedFailures(text) {
  const all = sections(text).filter(s => s.level === 2);
  const failed = all.filter(s => s.title.startsWith('✗'));
  const picked = failed.length ? failed : all.filter(s => s.title.startsWith('⚠'));
  return picked.map(s => [`- ${s.title}`, ...s.lines.filter(l => l.trim()).map(l => `  ${cut(l.trim(), 500)}`)].join('\n')).join('\n');
}

// reviewFindings(text) — code-review-<var>.md / security-review-<var>.md
// (written whole by each review): the review as written — its heading, its
// findings — without "## For the merge request description", which is for
// the merge request, not the fix. '' for an empty file.
export function reviewFindings(text) {
  const kept = [];
  let skipping = false, level = 0;
  for (const s of sections(text)) {
    if (skipping && s.level > 0 && s.level <= level) skipping = false;
    if (!skipping && /^for the merge request description/i.test(s.title)) { skipping = true; level = s.level; continue; }
    if (skipping) continue;
    kept.push(...(s.level ? [`${'#'.repeat(s.level)} ${s.title}`] : []), ...s.lines);
  }
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// The steps that send Generate Solution back with a failure on file: each
// one's name, the work file (<file>-<variation>.md) it leaves, how to read it,
// and what its send-back itself says.
export const SEND_BACKS = {
  'check-numbered-files': { name: 'Check Numbered Files', file: 'numbered-files-check', read: numberedFailures, lead: 'numbered files to renumber' },
  'automated-testing': { name: 'Automated Testing', file: 'automated-test-results', read: checkFailures, lead: 'automated tests failing' },
  'ci-checks': { name: 'CI Checks', file: 'ci-checks-results', read: checkFailures, lead: 'CI checks failing' },
  'code-review': { name: 'Code Review', file: 'code-review', read: reviewFindings, lead: 'not approved (is-approved: false); its findings' },
  'security-review': { name: 'Security Review', file: 'security-review', read: reviewFindings, lead: 'not approved (is-approved: false); its findings' },
};

// Steps that send it back with nothing on file to read: what the send-back means.
const OTHER_SEND_BACKS = {
  'await-dependencies': { name: 'Await Sequential Merge', failure: 'a planned merge request of this ticket was never created: build it, push its branch and record it (merge-request:create)' },
  'merge-awaited': { name: 'Merge the Awaited', failure: 'merging the awaited merge requests ended at rebuild: see execution-plan and the latest change-log entries for what must change' },
};

// bounded(text, file) — text cut to SENT_BACK_LIMIT, saying where the rest is.
export function bounded(text, file) {
  if (text.length <= SENT_BACK_LIMIT) return text;
  const tail = `\n… (cut; the rest in ${file})`;
  return text.slice(0, SENT_BACK_LIMIT - tail.length) + tail;
}

// failureOf(folder, variation, step) — { step, name, file, failure } for a
// send-back by `step`, its failure read from the ticket's work `folder`;
// null when `step` sends nothing back.
export function failureOf(folder, variation, step) {
  const other = OTHER_SEND_BACKS[step];
  if (other) return { step, name: other.name, file: null, failure: other.failure };
  const spec = SEND_BACKS[step];
  if (!spec) return null;
  const file = `${spec.file}-${variation}.md`;
  let text;
  try { text = readFileSync(join(folder, file), 'utf8'); } catch { return { step, name: spec.name, file, failure: `${spec.lead}: see ${file} (not found)` }; }
  let found = '';
  try { found = spec.read(text); } catch { found = ''; }
  const failure = found ? `${spec.lead} (${file}):\n${found}` : `${spec.lead}: see ${file} (no failure could be read from it)`;
  return { step, name: spec.name, file, failure: bounded(failure, file) };
}

// sentBackBy(changes, into) — the step that sent a run into `into`
// (generate-solution) on its latest entry: the from-state of its latest
// change into it, or — that being NOTE_SEND_BACK — of the latest change
// into that before it. undefined for a first entry (from null) or none.
export function sentBackBy(changes = [], into = 'generate-solution') {
  const list = (changes ?? []).filter(c => c && !c['sub-state-change']);
  const at = list.findLastIndex(c => c['to-state'] === into && c['from-state'] !== into);
  if (at < 0) return undefined;
  const from = list[at]['from-state'];
  if (from !== NOTE_SEND_BACK) return from ?? undefined;
  const note = list.slice(0, at).findLast(c => c['to-state'] === NOTE_SEND_BACK && c['from-state'] !== NOTE_SEND_BACK);
  return note?.['from-state'] ?? undefined;
}

// sentBackText(folder, variation, changes, into) — the {sent-back} text
// generate-solution-grouped is given: '' unless its latest entry is a
// send-back (SEND_BACKS, or one of the others); else, between blank lines,
// who sent it back and the failure, and what to do about it.
export function sentBackText(folder, variation, changes, into = 'generate-solution') {
  const by = sentBackBy(changes, into);
  const found = by ? failureOf(folder, variation, by) : null;
  if (!found) return '';
  return [
    '',
    `You were sent back by ${found.name} (${found.step}): ${found.failure}`,
    'Fix this first. Finishing with no change sends the ticket round again; a no-change finish is allowed only when you show the failure is not this ticket\'s code, and you then write why in the change log.',
    '',
  ].join('\n');
}
