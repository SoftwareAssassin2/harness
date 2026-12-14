// A step's script-succeeds exit check that fails (Generate Automated Tests on
// automated-tests:verify-exist-and-runnable) is kept on the variation as
// check-failures (facts.js keepCheckFailure, through ticket:record-output):
// control ran it and kept only its no. Blocked's prompts are given it
// (blockHistory → {problem}), and Check First's re-run of a failing check
// (ticket:recheck-block's recheck) is said in {problem} too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ticketFacts, blockHistory, checkFailures, problemOf } from '../../src/control/facts.js';

const CHECK = './agent.sh automated-tests:verify-exist-and-runnable {project} {ticket} {variation}';
const FILLED = './agent.sh automated-tests:verify-exist-and-runnable demo DEMO-1 A';

function setup({ failing = true, output = 'list command failed (exit 1)\nundefined: NewThing', tickets } = {}) {
  const calls = [];
  const ticket = { key: 'DEMO-1', variations: [{ name: 'A', 'harness-status': { state: 'build' }, 'state-changes': [] }] };
  const project = { id: 'demo', tickets: tickets ?? [ticket] };
  const ctx = {
    memory: {}, log: () => {}, now: () => new Date('2026-12-01T10:00:00Z'), paths: { projects: '/none' },
    succeeds: (argv, vm, who, onFail) => { if (failing) onFail?.({ exit: 1, output }); return !failing; },
    cli: async args => { calls.push(args); return ''; },
  };
  // An agent's turn's evaluation (finish.js: turn/<agent>/<started>), or a step's polled one (steps.js).
  const ask = (evaluation = `turn/Agent/${Math.random()}`) => ticketFacts(ctx, project, ticket, ticket.variations[0], undefined, undefined, evaluation).scriptSucceeds(CHECK);
  return { ctx, ticket, calls, ask };
}

test('a failing exit check is kept on the variation (check-failures, by command: exit, last lines, when); the same failure again is not written again; a pass writes nothing', () => {
  const s = setup();
  assert.equal(s.ask(), false);
  assert.equal(s.calls.length, 1);
  const [cmd, project, key, name, field, json] = s.calls[0];
  assert.deepEqual([cmd, project, key, name, field], ['ticket:record-output', 'demo', 'DEMO-1', 'A', 'check-failures']);
  assert.deepEqual(JSON.parse(json), { [FILLED]: { exit: 1, output: 'list command failed (exit 1)\nundefined: NewThing', at: '2026-12-01T10:00:00.000Z' } });
  s.ask();
  assert.equal(s.calls.length, 1, 'the same failure is kept once');
  // Already on the variation (a control restarted since): not written again either.
  const r = setup();
  r.ticket.variations[0]['check-failures'] = JSON.parse(json);
  r.ask();
  assert.equal(r.calls.length, 0);
  const p = setup({ failing: false });
  assert.equal(p.ask(), true);
  assert.equal(p.calls.length, 0);
  // A backlog ticket's checks are not kept (record-output writes the sprint only).
  const b = setup({ tickets: [] });
  b.ask();
  assert.equal(b.calls.length, 0);
  // Nor a step's polled wait (asked every tick: its failure is the wait itself), only an agent's turn's exit checks.
  const w = setup();
  w.ask('demo/DEMO-1 A/7');
  assert.equal(w.calls.length, 0);
});

test('Blocked\'s {problem} gives the exit checks that failed before the block, newest first, with their output; none once at another step, or recorded after the block', () => {
  const failures = {
    [FILLED]: { exit: 1, output: 'undefined: NewThing', at: '2026-12-01T09:59:00Z' },
    './agent.sh vm:setup-complete demo DEMO-1 A': { exit: 1, output: '', at: '2026-12-01T10:05:00Z' },   // Blocked's own find-where, after the block
    timestamp: '2026-12-01T10:05:00Z',
  };
  const variation = { 'harness-status': { state: 'blocked' }, 'check-failures': failures,
    'state-changes': [{ 'from-state': 'build', 'to-state': 'blocked', timestamp: '2026-12-01T10:00:00Z' }] };
  const history = blockHistory(variation);
  assert.match(history, /^Exit checks that failed before this block/);
  assert.match(history, /`\.\/agent\.sh automated-tests:verify-exist-and-runnable demo DEMO-1 A` exit 1, its last lines:\n {4}undefined: NewThing/);
  assert.doesNotMatch(history, /vm:setup-complete/);
  assert.equal(blockHistory({ ...variation, 'harness-status': { state: 'build' } }), '');
  assert.equal(checkFailures({}, undefined), '');
  // With earlier blocks kept, after them.
  const kept = blockHistory({ ...variation, blocks: [{ timestamp: 't', 'came-from': 'build/generate-automated-tests', summary: 'S', 'ended-at': 'blocked-for-human' }] });
  assert.match(kept, /^Earlier blocks of this ticket[\s\S]*\n\nExit checks that failed before this block/);
  const problem = problemOf({ id: 'r', project: 'demo', parent: { 'work-item': 'DEMO-1', variation: 'A' }, 'structured-output': {} }, [], { history });
  assert.match(problem, /undefined: NewThing/);
});

test('Check First\'s re-run of the failing check is said in {problem}: the command, where, its exit and last lines', () => {
  const run = { id: 'r', project: 'demo', parent: { 'work-item': 'DEMO-1', variation: 'A' },
    'structured-output': { summary: 'A loop: build/generate-automated-tests ran out of visits', rechecked: true, recheck: { at: 'build/generate-automated-tests', command: FILLED, exit: 1, output: 'list command failed (exit 1)\nundefined: NewThing' } } };
  assert.match(problemOf(run, []), /Check First re-ran `\.\/agent\.sh automated-tests:verify-exist-and-runnable demo DEMO-1 A` \(build\/generate-automated-tests\): exit 1, its last lines:\n {4}list command failed \(exit 1\)\n {4}undefined: NewThing/);
  const passed = { ...run, 'structured-output': { ...run['structured-output'], recheck: { ...run['structured-output'].recheck, exit: 0 } } };
  assert.doesNotMatch(problemOf(passed, []), /Check First re-ran/);
});
