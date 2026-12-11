// Operator Needed notifications (ASS-383): which tickets wait on the operator
// in each project, and which of them have just started to. Pure, but for the
// seen file's read and write. The phone's push notifications (ASS-381) are to
// reuse neededTickets and entered as they are.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import { blocksTicket } from '../control/engine.js';
import { operatorNeeded, sprintTickets, CREDENTIALS_ITEM } from '../tui/screens/shared.js';
import { problemText } from '../control/credentials.js';
import { gateWaits, needsYou, noticeText } from '../tui/ticket.js';

// How much of one field goes to the summarizer: enough for its point, never a whole document.
const FIELD = 1500;
const cut = text => (text == null || text === '' ? undefined : String(text).length > FIELD ? `${String(text).slice(0, FIELD)}…` : String(text));

// blockingQuestions(project, key) — the open blocking questions (blocksTicket)
// asked on ticket `key` among the project's (load.js loadQuestions), each
// { question, where, index }: its text cut as reasonOf gives it, and where it
// is — `where` 'global' or the ticket's work folder, `index` its place (from 0)
// in that questions file —, what question:answer takes to answer it (ASS-506:
// ticket:operator-needed shows them so). One with no text is left out.
export const blockingQuestions = (project, key) => (project.questions ?? [])
  .filter(q => blocksTicket(q) && String(q['asked-on-ticket'] ?? '').toLowerCase() === key.toLowerCase() && cut(q.question))
  .map(q => ({ question: cut(q.question), where: q.source ?? null, index: q.index ?? null }));

// reasonOf(project, row) — why the ticket of sprintTickets' `row` waits on the
// operator, as the ticket screen shows it (ASS-383 AC3): only these fields,
// those it has, every one that applies — the open blocking `questions`' text
// first, so a question is never lost behind another reason; the pending
// requirements `change`'s new description; `gate` (needsYou's "what", without
// its tab), the step's human-action `instructions` and the gate's `choices`;
// `blocked` at its engine's blocked state; the variation's ai-feedback `short`
// and `long` only while it is blocked or waits at a gate — a step's own
// feedback while the variation still works (say, a merge request check's
// "Waiting on <repo> !<n>: its pipeline failed …") is not why it waits on the
// operator, and read as the reason it hid the open question; after them its
// `notices` from outside its flow (ai-notices, ASS-510), each marked as a
// notice (noticeText).
export function reasonOf(project, row) {
  const v = row.variation ?? {};
  const questions = blockingQuestions(project, row.key).map(q => q.question);
  const gate = gateWaits(row.gate) ? row.gate : null;
  const blocked = row.step?.['is-blocked-state'] === true;
  const feedback = blocked || gate;
  return {
    ...(questions.length ? { questions } : {}),
    ...(row['pending-requirements-change'] ? { change: cut(row['pending-requirements-change'].description) ?? '' } : {}),
    ...(blocked ? { blocked: true } : {}),
    ...(gate ? { gate: needsYou(gate, 0).replace(/ — tab \d+$/, ''), choices: gate.choices.map(c => c.decision) } : {}),
    ...(gate?.step?.action?.instructions ? { instructions: cut(gate.step.action.instructions) } : {}),
    ...(feedback && cut(v['ai-feedback-short']) ? { short: cut(v['ai-feedback-short']) } : {}),
    ...(feedback && cut(v['ai-feedback-long']) ? { long: cut(v['ai-feedback-long']) } : {}),
    ...(v['ai-notices']?.length ? { notices: v['ai-notices'].map(n => cut(noticeText(n))) } : {}),
  };
}

// neededRow(tickets, key) — of sprintTickets' `tickets`, the row (variation)
// of ticket `key` that waits: one at a gate or the blocked state ahead of the
// rest, else its first. neededTickets reports it; ticket:operator-needed
// (ASS-506) takes its gate's choices from it.
export function neededRow(tickets, key) {
  const rows = tickets.filter(t => t.key === key);
  return rows.find(t => gateWaits(t.gate) || t.step?.['is-blocked-state'] === true) ?? rows[0];
}

// neededTickets(state) — { <project id>: [{ key, title, variation, step, reason }] }:
// every project's Operator Needed tickets, operatorNeeded on its live sprint
// as the project menu's dots count them (ASS-370: the project selected, day
// null), each with the variation that waits — one at a gate or the blocked
// state ahead of the rest —, the step it waits at (its deepest) and reasonOf;
// a project its credentials hold, one item more (CREDENTIALS_ITEM, ASS-395:
// project true, its problems the reason's `credentials`).
export function neededTickets(state) {
  return Object.fromEntries(state.projects.map((project, i) => {
    const live = { ...state, project: i, day: null };
    const { tickets } = sprintTickets(live);
    const keys = operatorNeeded(live, tickets);
    return [project.id, [...keys].map(key => {
      // ASS-395: the project held by its credentials, one item for the project: its problems the reason.
      if (key === CREDENTIALS_ITEM) return { key, title: 'Project blocked by credentials', variation: null, step: null, project: true, reason: { credentials: project.credentialsHold.problems.map(problemText).join('; ') } };
      const row = neededRow(tickets, key);
      const step = row.gate?.step ?? row.status?.detailStep ?? row.step;
      return { key, title: row.title ?? '', variation: row.variation?.name ?? null, step: step?.name ?? step?.id ?? null, reason: reasonOf(project, row) };
    })];
  }));
}

// entered(seen, now) — { seen, entered }: `now` (neededTickets') against the
// keys `seen` ({ <project id>: [key] }) last time: `entered`, the tickets
// newly in a project's set, [{ project, ticket }], one each, never grouped;
// `seen`, now's keys — so a ticket that leaves drops out, and notifies again
// only once it comes back.
export function entered(seen, now) {
  const list = Object.entries(now).flatMap(([project, tickets]) => tickets
    .filter(t => !(seen[project] ?? []).includes(t.key)).map(ticket => ({ project, ticket })));
  return { seen: keysOf(now), entered: list };
}
export const keysOf = now => Object.fromEntries(Object.entries(now).map(([project, tickets]) => [project, tickets.map(t => t.key)]));

// The seen file (data/operator-needed-seen.json): { seen: { <project>: [key] } },
// so a restarted dashboard does not notify again. {} when missing or unreadable.
export function readSeen(file) {
  try { return JSON.parse(readFileSync(file, 'utf8')).seen ?? {}; } catch { return {}; }
}
// Written whole to a temp file beside it, then renamed over it: never half a file.
export function writeSeen(file, seen) {
  writeFileSync(`${file}.tmp`, `${JSON.stringify({ seen }, null, 4)}\n`);
  renameSync(`${file}.tmp`, file);
}
