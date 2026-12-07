// A pass over the steps' leases (workstation-steps.js tendSteps) ends and starts different ticket variations' steps in
// their VMs at once — vm:step-end and vm:step-start, each about 40 seconds live, once ran one lease at a time, every
// variation's step queued behind every other's — up to harness.json's vm-step-concurrency (VM_STEP_CONCURRENCY by
// default), while each variation's own end still comes before its own next start, and vm:create runs one at a time.
// agent.sh is a recorder whose calls take a while, counting how many run at once.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFileSync, writeFileSync } from 'node:fs';
import { controlFixture } from './control-fixture.js';
import { tendSteps, VM_STEP_CONCURRENCY, stepConcurrency } from '../../src/control/workstation-steps.js';
import { loadEnds } from '../../src/control/step-ends.js';

const NOW = Date.parse('2026-12-07T14:00:00Z');
const SUMMARY = '{"pushed":[],"push-failed":[],"committed":[],"discarded":[],"master-reset":[],"unclean":[],"set-aside":[]}';
const keys = n => Array.from({ length: n }, (_, i) => `ABC-${i + 1}`);

// Project p with n tickets, ABC-1 … ABC-n, each variation A at plan, its VM abc-<i>-a up, in a VM seat; agent.sh
// a recorder whose every call takes `ms`, and `concurrency` harness.json's vm-step-concurrency (none: the default).
function fixture(n, { ms = 40, concurrency, noVm = [] } = {}) {
  const c = controlFixture();
  const file = (...rest) => join(c.dir, ...rest);
  writeFileSync(file('projects', 'p', 'sprints', 'sprint-10', 'sprint.json'), JSON.stringify({ number: 10, bugs: [], spikes: [], features: keys(n).map(key => ({
    key, 'ticket-system-status': 'In Progress',
    variations: [{ name: 'A', 'harness-status': { state: 'plan', 'state-engine': 'example-development' }, 'state-changes': [], ...(noVm.includes(key) ? {} : { vm: { name: `${key.toLowerCase()}-a`, ip: '192.168.64.9', 'created-at': '2026-12-01T00:00:00Z' } }) }],
  })) }));
  writeFileSync(file('projects', 'p', 'seats.json'), JSON.stringify({ seats: keys(n).map(key => ({ kind: 'vm', key, variation: 'A' })) }));
  if (concurrency !== undefined) {
    const h = JSON.parse(readFileSync(file('harness.json'), 'utf8'));
    writeFileSync(file('harness.json'), JSON.stringify({ ...h, 'vm-step-concurrency': concurrency }));
  }
  c.ctx.now = () => new Date(NOW);
  c.ctx.memory.vmsUp = new Set(keys(n).map(k => `${k.toLowerCase()}-a`));
  const calls = [], events = [];
  let running = 0, most = 0;
  const now = {}, peak = {};
  c.ctx.cli = async args => {
    const what = args.join(' '), command = args[0];
    calls.push(what);
    most = Math.max(most, ++running);
    peak[command] = Math.max(peak[command] ?? 0, now[command] = (now[command] ?? 0) + 1);
    events.push(`begin ${what}`);
    await new Promise(r => setTimeout(r, ms));
    events.push(`end ${what}`);
    now[command]--; running--;
    return args[0] === 'vm:step-end' || args[0] === 'vm:step-start' ? SUMMARY : '{}';
  };
  const lease = (key, extra) => [`p/${key}/A`, { project: 'p', key, variation: 'A', scripts: new Set(), dispatching: 0, failures: 0, until: 0, step: 'Plan', who: `${key} A plan`, ...extra }];
  return {
    c, calls, events, lease,
    most: () => most,
    peak: command => peak[command] ?? 0,
    leases: entries => { c.ctx.memory.workstationSteps = new Map(entries); },
    tend: () => tendSteps(c.ctx, c.ctx.load().projects.find(p => p.id === 'p'), { workstations: [] }, file('projects', 'p'), () => {}),
    dir: file('projects', 'p'),
    log: () => c.lines.join('\n'),
  };
}

test('different variations\' step ends in their VMs run at once, at most VM_STEP_CONCURRENCY (4) of them', async () => {
  const s = fixture(6);
  // Six steps that ran in their VMs and ended (used), nothing asking for another: each one's end, then the lease gone.
  s.leases(keys(6).map(key => s.lease(key, { state: 'vm', vm: `${key.toLowerCase()}-a`, used: true, visit: '0', want: '0', wantedAt: NOW })));
  const started = Date.now();
  await s.tend();
  assert.deepEqual(s.calls.filter(x => x.startsWith('vm:step-end')).sort(), keys(6).map(k => `vm:step-end p ${k} A`).sort());
  assert.equal(VM_STEP_CONCURRENCY, 4);
  assert.equal(s.most(), 4, `the cap: ${s.events.join('\n')}`);
  assert.ok(Date.now() - started < 6 * 40, 'not one after another');
  assert.equal(s.c.ctx.memory.workstationSteps.size, 0, 'each lease done with');
  assert.deepEqual(loadEnds(s.dir).ends, {}, 'no end left pending');
  assert.equal(s.c.lines.filter(l => /its step \(not completed\) ended on its VM/.test(l)).length, 6, s.log());
});

test('harness.json\'s vm-step-concurrency sets the cap; 1 is one at a time, as before', async () => {
  for (const [n, want] of [[2, 2], [1, 1]]) {
    const s = fixture(5, { concurrency: n });
    s.leases(keys(5).map(key => s.lease(key, { state: 'vm-wanted', want: '0', wantedAt: NOW })));
    await s.tend();
    assert.equal(s.calls.filter(x => x.startsWith('vm:step-start')).length, 5);
    assert.equal(s.most(), want, s.events.join('\n'));
  }
  assert.equal(stepConcurrency({ harness: { 'vm-step-concurrency': 0 } }), VM_STEP_CONCURRENCY, 'a value that is no count: the default');
  assert.equal(stepConcurrency({ harness: { 'vm-step-concurrency': 'x' } }), VM_STEP_CONCURRENCY);
  assert.equal(stepConcurrency({ harness: { 'vm-step-concurrency': 6 } }), 6);
});

test('each variation\'s own step end precedes its own next step\'s start in its VM, while two variations\' handoffs overlap', async () => {
  const s = fixture(2);
  // Each ended a step (visit 0) and its variation's next step asks (want 1): the end, then the VM readied for the next.
  s.leases(keys(2).map(key => s.lease(key, { state: 'vm', vm: `${key.toLowerCase()}-a`, used: true, visit: '0', want: '1', wantedAt: NOW })));
  await s.tend();
  for (const key of keys(2)) {
    const end = s.events.indexOf(`end vm:step-end p ${key} A`), start = s.events.indexOf(`begin vm:step-start p ${key} A`);
    assert.ok(end >= 0 && start > end, `${key}: its end before its start:\n${s.events.join('\n')}`);
    const l = s.c.ctx.memory.workstationSteps.get(`p/${key}/A`);
    assert.deepEqual({ state: l.state, visit: l.visit, vm: l.vm }, { state: 'vm', visit: '1', vm: `${key.toLowerCase()}-a` });
  }
  // The two variations' handoffs overlap: both ends begin before either ends.
  assert.ok(s.events.indexOf('begin vm:step-end p ABC-2 A') < s.events.indexOf('end vm:step-end p ABC-1 A'), s.events.join('\n'));
  assert.ok(s.events.indexOf('begin vm:step-start p ABC-2 A') < s.events.indexOf('end vm:step-start p ABC-1 A'), s.events.join('\n'));
  assert.equal(s.most(), 2);
  assert.deepEqual(Object.keys(loadEnds(s.dir).ends).sort(), ['ABC-1 A', 'ABC-2 A'], 'each next step\'s end pending on its VM');
});

test('vm:create runs one at a time while other variations\' step starts go on beside it', async () => {
  const s = fixture(4, { noVm: ['ABC-1', 'ABC-2'] });
  s.leases(keys(4).map(key => s.lease(key, { state: 'vm-wanted', want: '0', wantedAt: NOW })));
  await s.tend();
  assert.deepEqual(s.calls.filter(x => x.startsWith('vm:create')).sort(), ['vm:create p ABC-1 A --vm', 'vm:create p ABC-2 A --vm']);
  assert.equal(s.peak('vm:create'), 1, s.events.join('\n'));
  assert.ok(s.events.indexOf('begin vm:step-start p ABC-3 A') < s.events.indexOf('end vm:create p ABC-1 A --vm'), `a start not held behind a create:\n${s.events.join('\n')}`);
});
