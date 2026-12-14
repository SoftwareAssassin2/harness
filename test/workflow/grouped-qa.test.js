// ASS-282: grouped-qa's QA Testing waits while QA works the ticket (the ticket
// system at In Testing, the pairing of the parent's qa step) and ends at Done
// when QA says Done; any other status QA sets — On Hold, or one sending the
// ticket back — ends the group at Blocked, and the parent qa step sends the
// ticket to Blocked, rather than leaving it parked at QA Testing for ever. An
// unknown status (none synced yet) is no reason to block: it waits too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { stepOf, answersGap, qaPassedStatuses, waitsOnTicketSystem } from '../../src/control/engine.js';
import { validateStateEngine } from '../../src/workflow/validate.js';
import { ROOT, loadEngines, walk } from '../support/engine-walk.js';

const engines = loadEngines();
// A ticket walked from the example's qa step, the ticket system at `status` while QA Testing waits.
const fromQa = status => walk(engines, 'example-development-grouped', { from: 'qa', stop: ['blocked', 'blocked-for-human'], answers: { 'grouped-qa/qa-testing': { ticketSystemStatus: status } } });

test('ASS-282 AC1: qa-testing has an exit on any status but Done (and In Testing, its in-progress pairing) towards blocked — through Confirm QA\'s Status, which reads the status live first — after its Done exit', () => {
  const exits = JSON.parse(readFileSync(join(ROOT, 'engines', 'grouped-qa', 'state-engine.json'), 'utf8')).steps.find(s => s.id === 'qa-testing')['exit-events'];
  assert.deepEqual(exits[0], { condition: { 'ticket-system-status': 'Done' }, 'move-to-state': 'done' }, 'the Done exit stays first');
  const parked = exits.find(e => e['move-to-state'] === 'confirm-qa-status');
  assert.ok(parked, JSON.stringify(exits));
  assert.ok(JSON.stringify(parked.condition).includes('"not":{"ticket-system-status":"Done"}'), JSON.stringify(parked.condition));
  assert.deepEqual(validateStateEngine(JSON.parse(readFileSync(join(ROOT, 'engines', 'grouped-qa', 'state-engine.json'), 'utf8')), ROOT, 'grouped-qa'), []);
});

test('ASS-282 AC2: at qa/qa-testing with the ticket system On Hold, confirmed by the ticket system, grouped-qa ends at blocked and the parent qa moves to blocked', () => {
  const { trail, end, rests } = fromQa('On Hold');
  assert.deepEqual(trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing', 'grouped-qa/confirm-qa-status', 'grouped-qa/blocked', 'example-development-grouped/blocked']);
  assert.equal(end, 'blocked');
  assert.equal(rests, false);
});

test('Confirm QA\'s Status: the ticket system still In Testing (the copy was stale) sends the ticket back to wait at QA Testing; Done, to done', () => {
  const stale = walk(engines, 'example-development-grouped', { from: 'qa', stop: ['blocked', 'blocked-for-human'], answers: {
    'grouped-qa/qa-testing': [{ ticketSystemStatus: 'In Review' }, { ticketSystemStatus: 'In Testing' }], 'grouped-qa/confirm-qa-status': { exitCode: 3, scriptOutput: { status: 'In Testing' } } } });
  assert.deepEqual(stale.trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing', 'grouped-qa/confirm-qa-status', 'grouped-qa/qa-testing']);
  assert.deepEqual([stale.end, stale.rests], ['qa-testing', true], 'waiting again');
  const done = walk(engines, 'example-development-grouped', { from: 'qa', answers: {
    'grouped-qa/qa-testing': { ticketSystemStatus: 'In Review' }, 'grouped-qa/confirm-qa-status': { exitCode: 0, scriptOutput: { status: 'Done' } } } });
  assert.deepEqual(done.trail.slice(-2), ['grouped-qa/done', 'example-development-grouped/done']);
});

test('ASS-282 AC2: any other non-Done status QA sets blocks the same way', () => {
  for (const status of ['On Hold', 'In Progress', 'To Do', 'Backlog', 'In Review', 'Blocked', 'Won\'t Do']) {
    assert.deepEqual(fromQa(status).trail.slice(-3), ['grouped-qa/confirm-qa-status', 'grouped-qa/blocked', 'example-development-grouped/blocked'], status);
  }
});

test('ASS-282: In Testing — QA still at work, the qa step\'s pairing — and an unknown status leave the ticket waiting at qa-testing', () => {
  for (const status of ['In Testing', null, undefined]) {
    const { trail, end, rests } = fromQa(status);
    assert.deepEqual(trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing'], String(status));
    assert.equal(end, 'qa-testing', String(status));
    assert.equal(rests, true, String(status));
  }
  assert.equal(stepOf(engines['example-development-grouped'], 'qa')['paired-ticket-system-status'], 'In Testing', 'the status the parent pairs with QA in progress');
});

test('ASS-282 AC3: at qa/qa-testing with the ticket system Done, it still goes to done', () => {
  const { trail, end } = walk(engines, 'example-development-grouped', { from: 'qa', answers: { 'grouped-qa/qa-testing': { ticketSystemStatus: 'Done' } } });
  assert.deepEqual(trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing', 'grouped-qa/done', 'example-development-grouped/done']);
  assert.equal(end, 'done');
});

test('ASS-282: a non-Done status at qa-testing is its own run\'s to answer — no gap for gap resolution; In Testing is no gap at all', () => {
  const at = { 'harness-status': { 'state-engine': 'example-development-grouped', state: 'qa', 'sub-status': { 'state-engine': 'grouped-qa', state: 'qa-testing' } } };
  for (const status of ['On Hold', 'In Progress', 'Done']) assert.equal(answersGap(engines['example-development-grouped'], at, status, engines), true, status);
});

// QA passes a ticket by moving it to In Acceptance (people accept it before Done): qa-testing's qa-passed-statuses.
test('(1) In Acceptance — QA passed it — leaves the ticket waiting at qa-testing (no exit, no agent, no seat), in no gap, as In Testing does', () => {
  const { trail, end, rests } = fromQa('In Acceptance');
  assert.deepEqual(trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing']);
  assert.deepEqual([end, rests], ['qa-testing', true]);
  const qa = engines['grouped-qa'], step = stepOf(qa, 'qa-testing');
  assert.deepEqual(qaPassedStatuses(step), ['In Acceptance']);
  assert.equal(waitsOnTicketSystem(step), true, 'a none step waiting on the outside: plan.js gives it no slot or seat');
  const at = { 'harness-status': { 'state-engine': 'example-development-grouped', state: 'qa', 'sub-status': { 'state-engine': 'grouped-qa', state: 'qa-testing' } } };
  assert.equal(answersGap(engines['example-development-grouped'], at, 'In Acceptance', engines), true, 'not left to gap resolution');
  assert.match(stepOf(qa, 'confirm-qa-status').action.command, / In Testing --or In Acceptance$/, 'Confirm QA\'s Status waits on it too');
});

test('(1)(2) a stale copy that Jira corrects to In Acceptance is a no-op round back to waiting; then Done finishes the group and the ticket', () => {
  const waiting = walk(engines, 'example-development-grouped', { from: 'qa', stop: ['blocked', 'blocked-for-human'], answers: {
    'grouped-qa/qa-testing': [{ ticketSystemStatus: 'In Review' }, { ticketSystemStatus: 'In Acceptance' }], 'grouped-qa/confirm-qa-status': { exitCode: 3, scriptOutput: { status: 'In Acceptance' } } } });
  assert.deepEqual(waiting.trail, ['example-development-grouped/qa', 'grouped-qa/qa-testing', 'grouped-qa/confirm-qa-status', 'grouped-qa/qa-testing']);
  assert.deepEqual([waiting.end, waiting.rests], ['qa-testing', true]);
  const confirm = stepOf(engines['grouped-qa'], 'confirm-qa-status')['exit-events'][0];
  assert.deepEqual([confirm.condition, confirm['move-to-state'], confirm.cause], [{ 'exit-code': 3 }, 'qa-testing', 'no-op-round'], 'no visit spent');
  // A later tick, waiting at qa-testing, reads Done (people accepted it): the group ends at done, the ticket too.
  const later = walk(engines, 'example-development-grouped', { from: 'qa', answers: { 'grouped-qa/qa-testing': { ticketSystemStatus: 'Done' } } });
  assert.deepEqual(later.trail.slice(-2), ['grouped-qa/done', 'example-development-grouped/done']);
});

test('qa-passed-statuses is validated: a list of names, on an is-qa step, none of them a status its exits leave on', () => {
  const qa = JSON.parse(readFileSync(join(ROOT, 'engines', 'grouped-qa', 'state-engine.json'), 'utf8'));
  const step = qa.steps.find(s => s.id === 'qa-testing');
  const errorsWith = change => { const copy = structuredClone(qa); change(copy.steps.find(s => s.id === 'qa-testing')); return validateStateEngine(copy, ROOT, 'grouped-qa'); };
  assert.deepEqual(errorsWith(() => {}), []);
  assert.match(errorsWith(s => { s['qa-passed-statuses'] = ['On Hold']; }).join('\n'), /qa-passed-statuses "On Hold", but an exit leaves on it/);
  assert.match(errorsWith(s => { s['qa-passed-statuses'] = 'In Acceptance'; }).join('\n'), /not a list of status names/);
  assert.match(errorsWith(s => { s['is-qa'] = false; }).join('\n'), /has qa-passed-statuses but is no is-qa step/);
  assert.deepEqual(qaPassedStatuses({ ...step, 'qa-passed-statuses': undefined }), ['In Acceptance'], 'an is-qa step listing none has In Acceptance');
  assert.deepEqual(qaPassedStatuses({ id: 'x' }), []);
});
