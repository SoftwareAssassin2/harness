// production-query from a ticket's machine and in the agents' prompts: db:query
// through the forwarder (the caller's own project, ticket and variation, the SQL
// on stdin, run on the Mac), and the guidance — vmWhereText's line, agent:dispatch's
// {production-query} paragraph — only for a project that configures it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixture } from '../agent-cli/harness-fixture.js';
import { authorize, startForwarder } from '../../src/control/forwarder.js';
import { vmWhereText } from '../../src/control/dispatch.js';

const run = promisify(execFile);
const ROOT = join(import.meta.dirname, '..', '..');
const CLIENT = join(ROOT, 'src', 'agent-cli', 'vm', 'in-vm', 'agent.sh');
const sha = t => createHash('sha256').update(t).digest('hex');
const PROMPTS = ['enrich-ac-grouped', 'generate-automated-tests-grouped', 'generate-solution-grouped', 'root-cause-analysis-grouped', 'test-grouped',
  'write-execution-plan-grouped', 'write-test-plan-grouped', 'troubleshoot-block-grouped', 'troubleshoot-block-on-host-grouped', 'classify-issue-grouped'];

// Project p of the fixture with a production-query whose tool prints the env, where it ran (cwd) and the SQL it got.
function configure(f) {
  const tool = join(f.dir, 'tool.sh');
  writeFileSync(tool, '#!/bin/bash\necho "env=$1 cwd=$PWD"\ncat "$2"\n');
  chmodSync(tool, 0o755);
  const file = join(f.dir, 'projects', 'p', 'project.json');
  writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), 'production-query': { command: [tool, '{env}', '{sql-file}'], cwd: f.dir, envs: ['prod', 'dev'], 'max-rows': 50 } }));
}

test('the forwarder lets db:query through for the VM\'s own project, ticket and variation, the SQL on stdin ("-") and at most --env <env> after it; anything else is refused', () => {
  const tokens = { 'abc-3-a': { project: 'p', ticket: 'ABC-3', variation: 'A', 'ticket-folder': '/x', 'token-sha256': sha('t') } };
  const may = (...argv) => authorize(tokens, [], 't', argv);
  assert.deepEqual(may('db:query', 'p', 'ABC-3', 'A', '-').argv, ['db:query', 'p', 'ABC-3', 'A', '-']);
  assert.deepEqual(may('db:query', 'p', 'abc-3', 'A', '-', '--env', 'dev').argv, ['db:query', 'p', 'abc-3', 'A', '-', '--env', 'dev']);
  assert.match(may('db:query', 'q', 'ABC-3', 'A', '-').refuse, /^project "q" is not this VM's p/);
  assert.match(may('db:query', 'p', 'ABC-4', 'A', '-').refuse, /^ticket "ABC-4" is not this VM's ABC-3/);
  assert.match(may('db:query', 'p', 'ABC-3', 'B', '-').refuse, /^variation "B" is not this VM's A/);
  assert.match(may('db:query', 'p', 'ABC-3', 'A', '/etc/passwd').refuse, /must be "-": the content goes on stdin/);
  assert.match(may('db:query', 'p', 'ABC-3', 'A', '-', '--env', 'dev', 'x').refuse, /takes at most 6 arguments/);
});

test('db:query from a VM: the in-VM agent.sh sends the SQL on stdin, the Mac runs the tool (in its cwd) and the VM gets its output; a write is refused by the harness', async () => {
  const f = fixture();
  configure(f);
  const home = join(f.dir, 'home'), folder = join(f.dir, 'projects', 'p', 'work', 'ABC-3');
  mkdirSync(home, { recursive: true }); mkdirSync(folder, { recursive: true });
  writeFileSync(join(home, 'vm-tokens.json'), JSON.stringify({ 'abc-3-a': { project: 'p', ticket: 'ABC-3', variation: 'A', 'ticket-folder': folder, 'token-sha256': sha('tok-77') } }));
  writeFileSync(join(home, 'agent-token'), 'tok-77\n');
  const lines = [];
  const server = await startForwarder({ root: ROOT, env: { ...f.env, HARNESS_HOME: home }, port: 0, log: (phase, text) => lines.push(`${phase} ${text}`) });
  const env = { ...process.env, AGENT_FORWARDER_URL: `http://127.0.0.1:${server.address().port}/run`, AGENT_TOKEN_FILE: join(home, 'agent-token') };
  const piped = (input, ...args) => new Promise(resolve => {
    const child = execFile(CLIENT, args, { env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.end(input);
  });
  try {
    const r = await piped('SELECT count(*) FROM job_runs WHERE day = current_date', 'db:query', 'p', 'ABC-3', 'A', '-', '--env', 'dev');
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.stdout, `env=dev cwd=${realpathSync(f.dir)}\nSELECT count(*) FROM job_runs WHERE day = current_date\n`);
    const write = await piped('UPDATE job_runs SET ok = true', 'db:query', 'p', 'ABC-3', 'A', '-');
    assert.equal(write.code, 3);
    assert.match(write.stderr, /refused: it starts with UPDATE/);
    const other = await piped('SELECT 1', 'db:query', 'p', 'ABC-4', 'A', '-');
    assert.equal(other.code, 77);
    assert.match(other.stderr, /refused by the host: ticket "ABC-4"/);
    const log = readFileSync(join(folder, 'db-queries-A.md'), 'utf8');
    assert.match(log, /env dev · exit 0 · 2 rows/);
    assert.match(log, /env prod · refused: it starts with UPDATE/);
    assert.ok(!lines.join('\n').includes('SELECT'), 'the forwarder logs no stdin');
  } finally { server.close(); }
});

test('vmWhereText tells a machine agent about db:query only when the project configures production-query', () => {
  const repositories = [{ url: 'https://github.com/o/app', description: 'The app.' }];
  const plain = vmWhereText({ id: 'p', json: { repositories } }, 'abc-3-a');
  assert.doesNotMatch(plain, /db:query|production/);
  const configured = vmWhereText({ id: 'p', json: { repositories, 'production-query': { command: ['tool', '{env}', '{sql-file}'], envs: ['prod', 'dev'], 'timeout-seconds': 30, 'max-rows': 200 } } }, 'abc-3-a');
  const line = configured.split('\n').at(-1);
  assert.match(line, /agent\.sh db:query p <ticket> <variation> - \[--env prod\|dev\]/);
  assert.match(line, /stopped after 30 s, at most 200 rows shown/);
  assert.match(line, /don't ask the operator for it/);
  assert.doesNotMatch(vmWhereText({ id: 'p', json: { repositories, 'production-query': { command: [] } } }, 'abc-3-a'), /db:query/, 'a wrong one is not offered');
});

test('the questions guidance and Blocked\'s Troubleshoot and Classify prompts carry {production-query} as a paragraph of its own', () => {
  for (const name of PROMPTS) assert.match(readFileSync(join(ROOT, 'prompts', name, 'prompt.txt'), 'utf8'), /\n\n\{production-query\}\n\n/, name);
});

test('agent:dispatch fills {production-query} with the db:query guidance for a configured project\'s ticket, and leaves the paragraph out otherwise', async () => {
  const f = fixture();
  writeFileSync(join(f.dir, 'prompts', 'generate-solution', 'prompt.txt'), 'Build it.\n\n{production-query}\n\nQuestions: ask.\n');
  await f.agent('agent:dispatch', 'Daredevil');
  const unset = f.inbox('Daredevil').at(-1);
  assert.match(unset, /Build it\.\n\nQuestions: ask\./);
  assert.doesNotMatch(unset, /production-query|db:query/);
  configure(f);
  await f.agent('agent:dispatch', 'Daredevil');
  const text = f.inbox('Daredevil').at(-1);
  const record = f.assignments().assignments.find(a => a['agent-name'] === 'Daredevil');
  assert.match(text, /Build it\.\n\nProduction data: this project lets you query its production database yourself/);
  assert.ok(text.includes(`db:query p ${record['work-item']} ${record.variation} - [--env prod|dev]\``), text);
  assert.match(text, /do not ask the operator for it/);
  assert.match(text, /shows at most 50 rows/);
  assert.match(text, new RegExp(`change-log-${record.variation}\\.md`));
  assert.doesNotMatch(text, /\{(project|ticket|variation|agent-sh)\}/);
  assert.match(text, /\n\nQuestions: ask\./);
});
