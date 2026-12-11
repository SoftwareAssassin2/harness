// ticket:qa-feedback's reading (qa-feedback.sh), in node to read the engines
// as recheck-block.js does:
//
//   node qa-feedback.js < input.json
//
// Input, gathered by the .sh: { variation (the variation's JSON), status (the
// ticket's ticket-system-status now), engine (the project's execution
// engine's name), engineFiles (every state-engine.json the project sees),
// comments (work/<KEY>/jira-comments.json: { "<id>": { author, created,
// updated, body } }, {} when none) }.
//
// Whether the variation's block is QA sending it back: it entered Blocked
// (its latest top-level entry into a quarantine step from another) from a
// step marked is-qa (grouped-qa's qa-testing, which exits to its group's
// blocked on any ticket-system status but Done, In Testing or none) — read
// as recheck-block.js reads the step it was blocked at — with QA's own
// status: the one the ticket had when it moved into Blocked
// (ticket-system-status-was on that change, kept by sprint.bash
// sync_paired_status as Blocked's paired status, On Hold, replaced it), else
// the ticket's status now unless it is Blocked's paired one. A QA status of
// Done or In Testing is no send-back (the QA step's visits ran out).
//
// Then QA's comments: those created since the variation last entered the QA
// step, newest first (an undated one kept unless its id shows it older).
// QA's latest decides: one reporting a failure — failed acceptance criteria
// or tests, an expectation not met, a bug, an error
// (FAILED) — and not a wait on something outside the code (WAITING: an
// account, access, another ticket, a person, a deploy) sends the ticket back
// to build; none, or one that waits or reports no failure, is the operator's.
//
// A QA status the QA steps read as passed (engine.js qaPassedStatuses: In
// Acceptance, a status QA sets on passing the ticket before people accept it
// and move it to Done) is no send-back and nothing for the operator: { qa:
// false, passed: true, at, status, why }, which the .sh resumes at QA.
//
// Prints { qa: false, why } — not QA's send-back — or { qa: true, status,
// since, comments: [{ author, created, body }…] (newest first), send-back:
// true|false, why }. Never fails: unreadable input is { qa: false, why }.
import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { qaPassedStatuses } from '../../control/engine.js';

export const FAILED = /\bfail(s|ed|ing|ure|ures)?\b|\bnot (work|pass)(ing|es|ed)?\b|\bdo(es)?n['’]?t (work|pass)\b|\bdo(es)? not (work|pass)\b|\bbroken\b|\bbugs?\b|\bexpect(s|ed|ing)?\b[^\n]{0,160}\b(got|gets|getting|but|instead|returns?|returned)\b|\berrors?\b|\bregress(ion|ed)?\b|\bmissing\b|\bincorrect(ly)?\b|\bwrong\b/i;
export const WAITING = /\bwaiting (on|for)\b|\bblocked (by|on)\b|\bdepends on\b|\bneeds? (an? |the )?(access|account|credentials?|permissions?|licen[cs]e|data)\b|\bno (access|account|credentials?|permissions?)\b|\buntil\b[^\n]{0,80}\b(deploy(ed)?|released?|merged|ready|available|back)\b|\bon hold (for|until|while)\b/i;

function engines(files = []) {
  const all = {};
  for (const file of files) try { all[basename(dirname(file))] = JSON.parse(readFileSync(file, 'utf8')); } catch { /* unreadable: left out */ }
  return all;
}
const stepOf = (engine, id) => (engine?.steps ?? []).find(s => s.id === id);
const quarantine = (engine, id) => { const s = stepOf(engine, id); return s != null && (s.sequence === 0 || s['is-blocked-state'] === true || s['follow-return-to-state'] === true); };
// deepest(change) — its deepest sub-state change (the change itself at the top level).
const deepest = c => { let s = c; while (s?.['sub-state-change']) s = s['sub-state-change']; return s; };
const time = t => { const n = Date.parse(t ?? ''); return Number.isNaN(n) ? null : n; };

export function qaFeedback({ variation = {}, status = null, engine: name, engineFiles = [], comments = {}, failed = null } = {}) {
  const all = engines(engineFiles), top = all[name];
  if (!top) return { qa: false, why: `the project's engine ${name || '(none)'} could not be read` };
  const changes = variation['state-changes'] ?? [];
  const i = changes.findLastIndex(c => !c['sub-state-change'] && quarantine(top, c['to-state']) && c['from-state'] != null && !quarantine(top, c['from-state']));
  if (i < 0) return { qa: false, why: 'its state changes do not say which step it was blocked at' };
  const from = changes[i]['from-state'];
  const levels = [{ engine: name, id: from }];
  const within = changes.slice(0, i).findLast(c => c['sub-state-change'] && c['to-state'] === from);
  for (let s = within?.['sub-state-change']; s; s = s['sub-state-change']) levels.push({ engine: s['state-engine'], id: s['to-state'], from: s['from-state'] });
  const last = levels.at(-1);
  const left = levels.length > 1 && stepOf(all[last.engine], last.id)?.['is-done'] === true && last.from ? last.from : last.id;
  if (stepOf(all[last.engine], left)?.['is-qa'] !== true) return { qa: false, why: `it was blocked at ${[...levels.slice(0, -1).map(l => l.id), left].join('/')}, no QA step` };
  const paired = stepOf(top, changes[i]['to-state'])?.['paired-ticket-system-status'];
  const was = changes[i]['ticket-system-status-was'];
  const qaStatus = typeof was === 'string' && was !== '' ? was : (status != null && status !== paired ? status : null);
  // Since it last entered QA: the latest change before the block whose deepest move is into a QA step of
  // that engine from a step that is not one (QA Testing and Confirm QA's Status pass the ticket between
  // them, grouped-qa), else the top-level move into the QA group.
  const isQa = id => stepOf(all[last.engine], id)?.['is-qa'] === true;
  const into = changes.slice(0, i).findLast(c => c['sub-state-change'] && deepest(c)['state-engine'] === last.engine && isQa(deepest(c)['to-state']) && !isQa(deepest(c)['from-state']))
    ?? changes.slice(0, i).findLast(c => !c['sub-state-change'] && c['to-state'] === from);
  const since = into?.timestamp ?? null;
  const at = `${levels.slice(0, -1).map(l => l.id).join('/')}/${left}`;
  // The harness's own move to In Testing, refused by the ticket system since the ticket entered QA
  // (ticket-system-status-failed, ticket:set-ticket-system-status; Confirm QA's Status tried it again):
  // the status QA Testing read was never QA's, so nothing QA said is read; it is the operator's. Since the
  // top-level move into the QA group, whose paired status that set was (the run inside starts after it).
  const entered = time(changes.slice(0, i).findLast(c => !c['sub-state-change'] && c['to-state'] === from && c['from-state'] !== from)?.timestamp);
  const testing = stepOf(top, from)?.['paired-ticket-system-status'] ?? 'In Testing';
  // QA passed it: a status the QA steps wait on as passed, awaiting acceptance before Done (engine.js
  // qaPassedStatuses: In Acceptance) — no send-back and nothing for the operator: back to QA Testing to wait
  // (the .sh exits 0, the run done, the ticket following its return-to step, QA; sync_paired_status puts
  // the passed status back on the ticket system rather than the QA step's In Testing).
  const passed = [...new Set([stepOf(top, from), ...(all[last.engine]?.steps ?? [])].flatMap(qaPassedStatuses))];
  if (qaStatus != null && passed.includes(qaStatus)) {
    return { qa: false, passed: true, at, status: qaStatus, why: `QA passed the ticket: the ticket system said ${qaStatus} as it was blocked, a status QA Testing waits on until Done` };
  }
  if (failed && failed.status === testing && (entered == null || (time(failed.at) ?? Infinity) >= entered)) {
    return { qa: true, at, status: qaStatus, since, comments: [], 'send-back': false, 'set-failed': true, error: failed.error ?? null,
      why: `the harness could not move the ticket to ${testing} in the ticket system (${failed.error ?? 'no reason given'}), so ${qaStatus ?? 'its status'} was never QA's` };
  }
  if (qaStatus === 'Done') return { qa: false, why: `the ticket system said ${qaStatus} as it was blocked: QA did not send it back (the QA step's visits ran out)` };
  // A comment with no created (acli prints no dates; jira.js reads them from
  // REST, which can fail) is not dropped: Jira's comment ids rise over time,
  // so one is QA's unless its id is no newer than a dated comment made before
  // QA was entered, and comments are ordered by id where both have numeric
  // ones (else by created) — the newest QA comment is still read.
  const written = Object.entries(comments && typeof comments === 'object' ? comments : {})
    .filter(([, c]) => c && typeof c.body === 'string' && c.body.trim() !== '')
    .map(([id, c]) => ({ ...c, n: /^\d+$/.test(id) ? Number(id) : null, t: time(c.created) }));
  const cut = since == null ? null : time(since);
  const before = Math.max(-Infinity, ...written.filter(c => c.t != null && cut != null && c.t < cut && c.n != null).map(c => c.n));
  const listed = written
    .filter(c => cut == null || (c.t != null ? c.t >= cut : c.n == null || c.n > before))
    .sort((a, b) => (a.n != null && b.n != null ? b.n - a.n : (b.t ?? 0) - (a.t ?? 0)))
    .map(c => ({ author: c.author ?? null, created: c.created ?? null, body: c.body.trim() }));
  // In Testing as it was blocked (the QA step's visits ran out): QA has not moved it, so it is no send-back —
  // unless QA's latest comment since it entered QA reports a failure, which is never sent back to QA Testing.
  if (qaStatus === 'In Testing' && !(listed.length && FAILED.test(listed[0].body) && !WAITING.test(listed[0].body))) {
    return { qa: false, recheck: true, why: `the ticket system said ${qaStatus} as it was blocked, and QA's latest comment reports no failure: QA did not send it back (the QA step's visits ran out)` };
  }
  const base = { qa: true, at, status: qaStatus, since, comments: listed };
  if (!listed.length) return { ...base, 'send-back': false, why: `QA set ${qaStatus ?? 'the ticket'} off In Testing with no comment since it entered QA${since ? ` (${since})` : ''}` };
  const newest = listed[0].body;
  if (WAITING.test(newest)) return { ...base, 'send-back': false, why: 'QA\'s latest comment waits on something outside the code' };
  if (!FAILED.test(newest)) return { ...base, 'send-back': false, why: 'QA\'s latest comment reports no failed acceptance criterion or test' };
  return { ...base, 'send-back': true, why: 'QA\'s latest comment reports a failure in the ticket\'s own work' };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let out;
  try { out = qaFeedback(JSON.parse(readFileSync(0, 'utf8'))); } catch (error) { out = { qa: false, why: `its input could not be read: ${error.message}` }; }
  process.stdout.write(`${JSON.stringify(out)}\n`);
}
