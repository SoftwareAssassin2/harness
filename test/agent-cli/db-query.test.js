// db:query (src/agent-cli/db/query.js): one read statement run on the Mac by the
// project's production-query tool — here a stub that prints the env and the SQL
// it was given — with the harness's own guardrails: refused unless configured,
// refused unless a single read statement, the timeout enforced, the output cut
// to max-rows, every call logged to the ticket's db-queries-<variation>.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { productionQueryErrors, productionQuery } from '../../src/control/production-query.js';

const AGENT = join(import.meta.dirname, '..', '..', 'agent.sh');

// A projects folder with project p (work folder ABC-5) and a stub tool: by file it prints the env, the file's
// path and its SQL, then `ROWS` rows (its env), sleeping `SLEEP` seconds first; by stdin it prints the SQL it read.
function setup(productionQuery) {
  const dir = mkdtempSync(join(tmpdir(), 'db-query-'));
  const folder = join(dir, 'projects', 'p', 'work', 'ABC-5');
  mkdirSync(folder, { recursive: true });
  const tool = join(dir, 'tool.sh');
  writeFileSync(tool, `#!/bin/bash
if [[ "$1" == --stdin ]]; then echo "stdin env=$HARNESS_DB_ENV"; cat; exit 0; fi
sleep "\${SLEEP:-0}"
echo "env=$1 file=$2"
cat "$2"
for ((i = 1; i <= \${ROWS:-0}; i++)); do echo "row $i"; done
echo "the tool's own note" >&2
exit \${CODE:-0}
`);
  chmodSync(tool, 0o755);
  const json = { name: 'P', ...(productionQuery === undefined ? {} : { 'production-query': typeof productionQuery === 'function' ? productionQuery(tool) : productionQuery }) };
  writeFileSync(join(dir, 'projects', 'p', 'project.json'), JSON.stringify(json));
  return { dir, folder, tool, log: () => readFileSync(join(folder, 'db-queries-A.md'), 'utf8') };
}
const byFile = extra => tool => ({ command: [tool, '{env}', '{sql-file}'], envs: ['prod', 'dev'], ...extra });

function cli(dir, input, args, env = {}) {
  return new Promise(resolve => {
    const child = execFile(AGENT, args, { env: { ...process.env, PROJECTS_DIR: join(dir, 'projects'), ...env } }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.end(input);
  });
}

test('db:query runs one read statement through the tool, the SQL in a temp file ({sql-file}) and the env asked for ({env}, the first by default); the file is gone after', async () => {
  const { dir, log } = setup(byFile());
  const r = await cli(dir, 'SELECT id FROM rules WHERE id = 7 LIMIT 1;\n', ['db:query', 'p', 'abc-5', 'A', '-']);
  assert.equal(r.code, 0, r.stderr);
  const [first, sql] = r.stdout.split('\n');
  assert.match(first, /^env=prod file=\S+\/query\.sql$/);
  assert.equal(sql, 'SELECT id FROM rules WHERE id = 7 LIMIT 1;');
  assert.ok(!existsSync(first.replace(/^.* file=/, '')), 'the temp SQL file is removed');
  assert.match(r.stderr, /the tool's own note/, 'its stderr passes through');
  const dev = await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-', '--env', 'dev']);
  assert.match(dev.stdout, /^env=dev /);
  assert.match((await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-', '--env=dev'])).stdout, /^env=dev /);
  assert.match(log(), /env prod · exit 0 · 2 rows · \d+\.\d s/);
  assert.match(log(), /env dev · exit 0/);
});

test('db:query gives the SQL on stdin when the command names no {sql-file}, with HARNESS_DB_ENV; a host agent may give a file path in place of -', async () => {
  const { dir } = setup(tool => ({ command: [tool, '--stdin'] }));
  const r = await cli(dir, 'VALUES (1)', ['db:query', 'p', 'ABC-5', 'A', '-']);
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, 'stdin env=\nVALUES (1)\n');
  const file = join(dir, 'q.sql');
  writeFileSync(file, 'SHOW statement_timeout');
  assert.equal((await cli(dir, '', ['db:query', 'p', 'ABC-5', 'A', file])).stdout, 'stdin env=\nSHOW statement_timeout\n');
  assert.match((await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-', '--env', 'prod'])).stderr, /refused: project p names no envs, so --env is not taken/);
});

test('db:query refuses (exit 3) a project without production-query, or a wrong one, running nothing', async () => {
  const none = setup(undefined);
  const r = await cli(none.dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-']);
  assert.equal(r.code, 3);
  assert.match(r.stderr, /refused: project p has no production-query in its project\.json/);
  const wrong = setup({ command: 'psql -c', 'max-rows': 0 });
  const w = await cli(wrong.dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-']);
  assert.equal(w.code, 3);
  assert.match(w.stderr, /production-query is wrong \(production-query\.command must be a non-empty list.*max-rows must be a whole number from 1 to 10000\)/);
});

test('db:query refuses a statement that is not a single read (exit 3, saying why), runs nothing, and logs the refusal', async () => {
  const { dir, log } = setup(byFile());
  for (const [sql, why] of [['DELETE FROM rules', /starts with DELETE/], ['SELECT 1; SELECT 2', /more than one statement/], ['EXPLAIN ANALYZE SELECT 1', /ANALYZE is not allowed/], ['SELECT pg_terminate_backend(1)', /side effects/]]) {
    const r = await cli(dir, sql, ['db:query', 'p', 'ABC-5', 'A', '-']);
    assert.equal(r.code, 3, sql);
    assert.match(r.stderr, why, sql);
    assert.match(r.stderr, /Nothing was run/);
    assert.equal(r.stdout, '');
  }
  assert.equal((log().match(/· refused: /g) ?? []).length, 4);
  const env = await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-', '--env', 'staging']);
  assert.equal(env.code, 3);
  assert.match(env.stderr, /refused: env staging is not one of prod, dev/);
});

test('db:query shows at most max-rows lines of the output, saying on stderr it cut the rest; the log says truncated', async () => {
  const { dir, log } = setup(byFile({ 'max-rows': 5 }));
  const r = await cli(dir, 'SELECT * FROM rows LIMIT 100', ['db:query', 'p', 'ABC-5', 'A', '-'], { ROWS: '20' });
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout.trimEnd().split('\n').length, 5);
  assert.match(r.stdout, /row 3\n$/);
  assert.match(r.stderr, /output truncated: showing 5 of 22 lines \(max-rows 5\)/);
  assert.match(log(), /exit 0 · 22 rows \(truncated to 5\)/);
});

test('db:query stops the tool after timeout-seconds (exit 124, saying so) and logs it', async () => {
  const { dir, log } = setup(byFile({ 'timeout-seconds': 1 }));
  const started = Date.now();
  const r = await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-'], { SLEEP: '30' });
  assert.equal(r.code, 124);
  assert.ok(Date.now() - started < 10_000, 'killed, not waited for');
  assert.match(r.stderr, /timed out: stopped after 1 s/);
  assert.match(log(), /timed out after 1 s · exit 124/);
});

test('db:query passes the tool\'s exit code on; the log holds when, env, outcome, the SQL\'s hash and the SQL — never its output', async () => {
  const { dir, log } = setup(byFile());
  const sql = 'SELECT secret_column FROM t LIMIT 1';
  const r = await cli(dir, sql, ['db:query', 'p', 'ABC-5', 'A', '-'], { CODE: '2', ROWS: '1' });
  assert.equal(r.code, 2);
  const text = log();
  assert.match(text, /^## \d{4}-\d\d-\d\dT[\d:.]+Z · env prod · exit 2 · 3 rows · /m);
  assert.ok(text.includes(createHash('sha256').update(sql).digest('hex')));
  assert.ok(text.includes(`\`\`\`sql\n${sql}\n\`\`\``));
  assert.ok(!text.includes('row 1'), 'no output is logged');
  assert.deepEqual(readdirSync(join(dir, 'projects', 'p', 'work', 'ABC-5')), ['db-queries-A.md']);
});

test('db-queries-<variation>.md is the harness\'s own: work:write and work:append refuse it', async () => {
  const { dir } = setup(byFile());
  for (const command of ['work:write', 'work:append']) {
    const r = await cli(dir, 'x\n', [command, 'p', 'ABC-5', 'A', 'db-queries.md']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /db-queries-A\.md is the harness's own/);
  }
});

test('db:query: a wrong usage, an unknown ticket or a bad argument fails (1)', async () => {
  const { dir } = setup(byFile());
  assert.match((await cli(dir, '', ['db:query', 'p', 'ABC-5', 'A'])).stderr, /usage: db:query/);
  assert.match((await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-9', 'A', '-'])).stderr, /ABC-9 has no work folder in p/);
  assert.match((await cli(dir, 'SELECT 1', ['db:query', 'p', '../x', 'A', '-'])).stderr, /invalid ticket/);
  assert.match((await cli(dir, 'SELECT 1', ['db:query', 'p', 'ABC-5', 'A', '-', '--verbose'])).stderr, /unknown argument "--verbose"/);
});

test('productionQueryErrors names each wrong field; productionQuery fills the defaults and expands ~ in cwd', () => {
  assert.deepEqual(productionQueryErrors({}), []);
  assert.deepEqual(productionQueryErrors({ 'production-query': { command: ['tool', '--file', '{sql-file}'] } }), []);
  assert.deepEqual(productionQueryErrors({ 'production-query': [] }), ['production-query must be an object']);
  assert.deepEqual(productionQueryErrors({ 'production-query': { command: ['t', '{sql}'], envs: ['prod', 'dev'], extra: 1, 'timeout-seconds': 601 } }), [
    'production-query: unknown key "extra"',
    'production-query.command: unknown placeholder {sql} (only {sql-file}, {env} and {timeout-seconds})',
    'production-query.command must use {env}: envs lists more than one',
    'production-query.timeout-seconds must be a whole number from 1 to 600',
  ]);
  assert.deepEqual(productionQueryErrors({ 'production-query': { command: ['t'], envs: ['a', 'a'], cwd: '' } }), ['production-query.cwd must be a non-empty string', 'production-query.envs names an env twice']);
  assert.deepEqual(productionQuery({ 'production-query': { command: ['t'], cwd: '~/tools' } }, '/home/u'), { command: ['t'], cwd: '/home/u/tools', envs: [], timeoutSeconds: 60, maxRows: 500 });
  assert.equal(productionQuery({ 'production-query': { command: [] } }), null);
  assert.equal(productionQuery({}), null);
});
