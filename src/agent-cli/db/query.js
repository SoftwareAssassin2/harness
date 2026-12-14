// db:query (query.sh): one read-only statement run against a project's
// production database by the project's own query tool, on the Mac — for an
// agent anywhere: on the host directly, in a ticket's VM, workstation or cloud
// VM through the forwarder (forwarder-allowlist.json: its project, ticket and
// variation the caller's own, the SQL on stdin, "-").
//
//   node query.js <project> <ticket-key> <variation> <sql-file|-> [--env <env>]
//
// Refuses (exit 3, saying what and why) unless the project configures
// production-query (src/control/production-query.js) and the SQL passes
// sql-guard.js checkSql: a single read statement. Runs the configured command
// (no shell) in its cwd with {sql-file}, {env} and {timeout-seconds} filled —
// the statement in a 0600 temp file, removed after, or on its stdin when the
// command names no {sql-file} — and HARNESS_DB_ENV set to the env; kills its
// process group after timeout-seconds (exit 124). Prints at most max-rows
// lines of its stdout, saying on stderr when it dropped the rest; its stderr
// is passed through. Exits with the command's code.
//
// Every call, run or refused, is logged to the ticket's work folder,
// db-queries-<variation>.md (harness-owned: work:write and work:append refuse
// it): when, the env, the outcome (exit, rows, duration, truncated; or why it
// was refused), the statement's SHA-256 and the statement itself — never its
// output, nor anything of the tool's credentials. PROJECTS_DIR overrides the
// projects folder (tests).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkSql } from './sql-guard.js';
import { productionQuery, productionQueryErrors } from '../../control/production-query.js';

const ROOT = join(import.meta.dirname, '..', '..', '..');
const SEGMENT = /^[A-Za-z0-9_-]+$/;
const KILL_GRACE_MS = 5000;
const STDOUT_CAP = 8 << 20;
const USAGE = 'usage: db:query <project> <ticket-key> <variation> <sql-file|-> [--env <env>]   (the SQL on stdin with -)';

// fail(code, message) — stops main with `code`, `message` on stderr (exitCode, not exit(): a pipe's output is
// written asynchronously on macOS, and exit() would cut it short).
class Stop extends Error { constructor(code, message) { super(message); this.code = code; } }
const fail = (code, message) => { throw new Stop(code, message); };

// fence(text) — a markdown code fence longer than any run of backquotes in `text`.
const fence = text => '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map(m => m[0].length + 1)));

// logEntry(file, { env, outcome, sql }) — one entry appended (one write, O_APPEND) to db-queries-<variation>.md.
function logEntry(file, { env, outcome, sql }) {
  const hash = createHash('sha256').update(sql).digest('hex');
  const f = fence(sql);
  const entry = `## ${new Date().toISOString()} · env ${env || '(default)'} · ${outcome}\n\nsha256 \`${hash}\`\n\n${f}sql\n${sql.replace(/\n?$/, '\n')}${f}\n\n`;
  try { appendFileSync(file, entry, { mode: 0o600 }); } catch (error) { process.stderr.write(`db:query: could not log the query to ${file}: ${error.message}\n`); }
}

// parse(argv) — { project, ticket, variation, source, env } or a usage failure.
function parse(argv) {
  const [project, ticket, variation, source, ...rest] = argv;
  if (!project || !ticket || !variation || !source) fail(1, USAGE);
  let env = null;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--env' && rest[i + 1] !== undefined) env = rest[++i];
    else if (rest[i].startsWith('--env=')) env = rest[i].slice(6);
    else fail(1, `unknown argument ${JSON.stringify(rest[i])}\n${USAGE}`);
  }
  for (const [what, value] of [['project', project], ['ticket', ticket], ['variation', variation]]) if (!SEGMENT.test(value)) fail(1, `invalid ${what} ${JSON.stringify(value)}`);
  if (env !== null && !SEGMENT.test(env)) fail(1, `invalid env ${JSON.stringify(env)}`);
  return { project, ticket: ticket.toUpperCase(), variation, source, env };
}

const readStdin = () => new Promise((resolve, reject) => {
  const chunks = [];
  process.stdin.on('data', c => chunks.push(c)).on('end', () => resolve(Buffer.concat(chunks).toString('utf8'))).on('error', reject);
});

// run(config, words, cwd, sql, env) — the command run: { code, stdout, stderr, timedOut, ms }.
function run(config, argv, sql, sqlOnStdin, env) {
  return new Promise(resolve => {
    const started = Date.now();
    let stdout = Buffer.alloc(0), timedOut = false, killer;
    const child = spawn(argv[0], argv.slice(1), { cwd: config.cwd ?? undefined, env: { ...process.env, HARNESS_DB_ENV: env }, stdio: [sqlOnStdin ? 'pipe' : 'ignore', 'pipe', 'inherit'], detached: true });
    if (sqlOnStdin) { child.stdin.on('error', () => {}); child.stdin.end(sql); }
    child.stdout.on('data', chunk => { if (stdout.length < STDOUT_CAP) stdout = Buffer.concat([stdout, chunk]); });
    const group = signal => { try { process.kill(-child.pid, signal); } catch { try { child.kill(signal); } catch { /* gone */ } } };
    const timer = setTimeout(() => { timedOut = true; group('SIGTERM'); killer = setTimeout(() => group('SIGKILL'), KILL_GRACE_MS); }, config.timeoutSeconds * 1000);
    child.on('error', error => { clearTimeout(timer); clearTimeout(killer); resolve({ code: 127, stdout: '', error: error.message, timedOut: false, ms: Date.now() - started }); });
    child.on('close', (code, signal) => {
      clearTimeout(timer); clearTimeout(killer);
      resolve({ code: timedOut ? 124 : code ?? (signal === 'SIGKILL' ? 137 : 143), stdout: stdout.toString('utf8'), timedOut, ms: Date.now() - started });
    });
  });
}

async function main() {
  const { project, ticket, variation, source, env: asked } = parse(process.argv.slice(2));
  const projects = process.env.PROJECTS_DIR ?? join(ROOT, 'data', 'projects');
  const projectFile = join(projects, project, 'project.json');
  if (!existsSync(projectFile)) fail(1, `no project ${project}`);
  let json;
  try { json = JSON.parse(readFileSync(projectFile, 'utf8')); } catch (error) { fail(1, `${projectFile} could not be read: ${error.message}`); }
  if (!json['production-query']) fail(3, `refused: project ${project} has no production-query in its project.json, so the harness cannot query its production data; ask the operator instead`);
  const errors = productionQueryErrors(json);
  if (errors.length) fail(3, `refused: project ${project}'s production-query is wrong (${errors.join('; ')}); tell the operator`);
  const config = productionQuery(json);
  let folder;
  try { folder = realpathSync(join(projects, project, 'work', ticket)); } catch { fail(1, `${ticket} has no work folder in ${project}`); }
  const logFile = join(folder, `db-queries-${variation}.md`);

  let sql;
  if (source === '-') sql = await readStdin();
  else { try { sql = readFileSync(source, 'utf8'); } catch (error) { fail(1, `the SQL file ${source} could not be read: ${error.message}`); } }

  let env = asked ?? config.envs[0] ?? '';
  if (asked !== null && !config.envs.includes(asked)) {
    const why = config.envs.length ? `env ${asked} is not one of ${config.envs.join(', ')}` : `project ${project} names no envs, so --env is not taken`;
    logEntry(logFile, { env: asked, outcome: `refused: ${why}`, sql: sql ?? '' });
    fail(3, `refused: ${why}`);
  }

  const checked = checkSql(sql);
  if (!checked.ok) {
    logEntry(logFile, { env, outcome: `refused: ${checked.reason}`, sql });
    fail(3, `refused: ${checked.reason}. Nothing was run.`);
  }

  const usesFile = config.command.some(w => w.includes('{sql-file}'));
  const temp = usesFile ? mkdtempSync(join(tmpdir(), 'db-query-')) : null;
  const sqlFile = temp ? join(temp, 'query.sql') : '';
  if (temp) writeFileSync(sqlFile, `${checked.sql}\n`, { mode: 0o600 });
  const values = { 'sql-file': sqlFile, env, 'timeout-seconds': String(config.timeoutSeconds) };
  const argv = config.command.map(word => word.replace(/\{([a-z-]+)\}/g, (_, name) => values[name]));
  let result;
  try { result = await run(config, argv, `${checked.sql}\n`, !usesFile, env); } finally { if (temp) rmSync(temp, { recursive: true, force: true }); }

  const lines = result.stdout.split('\n');
  if (lines.at(-1) === '') lines.pop();
  const shown = lines.slice(0, config.maxRows);
  const truncated = lines.length > config.maxRows;
  if (shown.length) process.stdout.write(`${shown.join('\n')}\n`);
  if (truncated) process.stderr.write(`db:query: output truncated: showing ${config.maxRows} of ${lines.length} lines (max-rows ${config.maxRows}); narrow the query or add a LIMIT\n`);
  if (result.error) process.stderr.write(`db:query: the production-query command could not be started: ${result.error}\n`);
  if (result.timedOut) process.stderr.write(`db:query: timed out: stopped after ${config.timeoutSeconds} s (timeout-seconds); make the query cheaper (a LIMIT, indexed filters, EXISTS)\n`);
  const seconds = (result.ms / 1000).toFixed(1);
  const outcome = result.timedOut ? `timed out after ${config.timeoutSeconds} s · exit 124` : `exit ${result.code} · ${lines.length} rows${truncated ? ` (truncated to ${config.maxRows})` : ''} · ${seconds} s`;
  logEntry(logFile, { env, outcome, sql: checked.sql });
  process.exitCode = result.code;
}

main().catch(error => { process.stderr.write(`db:query: ${error.message}\n`); process.exitCode = error instanceof Stop ? error.code : 1; });
