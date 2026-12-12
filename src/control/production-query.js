// A project's production-query (project.json): the read-only query tool on the
// Mac that db:query (src/agent-cli/db/query.js) runs for an agent, so an agent
// that needs a fact only production data holds gets it itself rather than
// asking the operator. Optional; unset, db:query refuses and no prompt names it.
//
//   "production-query": {
//     "command": ["<executable>", "<arg>", "--env", "{env}", "--timeout", "{timeout-seconds}s", "--file", "{sql-file}"],
//     "cwd": "~/path/to/the/tool's/checkout",
//     "envs": ["prod", "dev"],
//     "timeout-seconds": 60,
//     "max-rows": 500
//   }
//
// command: the argv run on the Mac (no shell), each word's placeholders filled:
// {sql-file} the path of a temp file (0600) holding the one checked statement —
// without one, the statement goes on the command's stdin; {env} the env asked
// for; {timeout-seconds} the timeout. cwd (optional, a leading ~ expanded):
// where it runs. envs (optional): the env names an agent may ask for, the
// first the default; with more than one, the command must use {env}.
// timeout-seconds (1–600, default 60): the harness kills the command after it.
// max-rows (1–10000, default 500): lines of its output an agent is shown,
// the rest dropped and said to be. The tool keeps its own credentials and
// should itself force a read-only session and a statement timeout.

export const DEFAULTS = { 'timeout-seconds': 60, 'max-rows': 500 };
const KEYS = new Set(['command', 'cwd', 'envs', 'timeout-seconds', 'max-rows']);
const PLACEHOLDERS = new Set(['sql-file', 'env', 'timeout-seconds']);
const NAME = /^[A-Za-z0-9_-]+$/;

// productionQueryErrors(json) — what is wrong with project.json `json`'s
// production-query, each naming the field; [] when it is right or unset.
export function productionQueryErrors(json) {
  if (!json || !Object.hasOwn(json, 'production-query')) return [];
  const q = json['production-query'], at = 'production-query';
  if (typeof q !== 'object' || q === null || Array.isArray(q)) return [`${at} must be an object`];
  const errors = [];
  for (const key of Object.keys(q)) if (!KEYS.has(key)) errors.push(`${at}: unknown key "${key}"`);
  if (!Array.isArray(q.command) || !q.command.length || !q.command.every(w => typeof w === 'string' && w !== ''))
    errors.push(`${at}.command must be a non-empty list of non-empty strings (the argv; no shell)`);
  else for (const word of q.command) for (const [, name] of word.matchAll(/\{([^{}]*)\}/g))
    if (!PLACEHOLDERS.has(name)) errors.push(`${at}.command: unknown placeholder {${name}} (only {sql-file}, {env} and {timeout-seconds})`);
  if ('cwd' in q && (typeof q.cwd !== 'string' || !q.cwd)) errors.push(`${at}.cwd must be a non-empty string`);
  if ('envs' in q) {
    if (!Array.isArray(q.envs) || !q.envs.length || !q.envs.every(e => typeof e === 'string' && NAME.test(e))) errors.push(`${at}.envs must be a non-empty list of names (letters, digits, _ and -)`);
    else if (new Set(q.envs).size !== q.envs.length) errors.push(`${at}.envs names an env twice`);
    else if (q.envs.length > 1 && Array.isArray(q.command) && !q.command.some(w => typeof w === 'string' && w.includes('{env}'))) errors.push(`${at}.command must use {env}: envs lists more than one`);
  }
  for (const [key, max] of [['timeout-seconds', 600], ['max-rows', 10000]])
    if (key in q && !(Number.isInteger(q[key]) && q[key] >= 1 && q[key] <= max)) errors.push(`${at}.${key} must be a whole number from 1 to ${max}`);
  return errors;
}

// productionQuery(json, home) — the project's production-query with its
// defaults, { command, cwd (~ expanded with `home`, or null), envs ([] for
// none), timeoutSeconds, maxRows }; null when unset or wrong (productionQueryErrors).
export function productionQuery(json, home = process.env.HOME ?? '') {
  if (!json?.['production-query'] || productionQueryErrors(json).length) return null;
  const q = json['production-query'];
  const cwd = typeof q.cwd === 'string' ? q.cwd.replace(/^~(?=$|\/)/, home).replace(/^\$HOME(?=$|\/)/, home) : null;
  return { command: q.command, cwd, envs: q.envs ?? [], timeoutSeconds: q['timeout-seconds'] ?? DEFAULTS['timeout-seconds'], maxRows: q['max-rows'] ?? DEFAULTS['max-rows'] };
}

const envOption = config => (config.envs.length > 1 ? ` [--env ${config.envs.join('|')}]` : '');
const envDefault = config => (config.envs.length > 1 ? ` (${config.envs[0]} when --env is not given)` : '');

// productionQueryGuidance(config, call) — the paragraph agent:dispatch puts in a
// prompt's {production-query} (prompt.bash; the questions guidance, Blocked's
// Troubleshoot and Classify): `call` is the db:query command line up to the
// SQL, its placeholders left for fill_ticket ("{agent-sh} db:query {project}
// {ticket} {variation}").
export function productionQueryGuidance(config, call = '{agent-sh} db:query {project} {ticket} {variation}') {
  return `Production data: this project lets you query its production database yourself, read-only, through the harness on the Mac: \`${call} -${envOption(config)}\`, one read statement on stdin${envDefault(config)} — a host agent gives a temp file's path in place of -, as for every agent.sh content. Only SELECT, WITH … SELECT, EXPLAIN (without ANALYZE), SHOW, TABLE or VALUES runs; anything else is refused, saying why. When a fact you need lives only in production data (which rows a rule rejects, whether a scheduled job ran, a count in a result row), get it this way and do not ask the operator for it; a block, or a question, that waits only on such a fact is not the operator's. Keep each query small and bounded: a LIMIT, filters on indexed columns, EXISTS over COUNT(*) on a large table, never a full scan of a huge table; it is stopped after ${config.timeoutSeconds} s and shows at most ${config.maxRows} rows. Record each query and what it showed in change-log-{variation}.md. Ask the operator only when the data can't be reached this way (refused, failing, or not in the database) or the question is a decision, not a fact.`;
}

// productionQueryWhere(config, projectId) — the line vmWhereText gives every
// agent on a ticket's VM, workstation or cloud VM of a project that has one.
export function productionQueryWhere(config, projectId) {
  return `This project's production database can be queried read-only from here, on the Mac, by the harness: agent.sh db:query ${projectId} <ticket> <variation> -${envOption(config)}, one read statement (SELECT, WITH … SELECT, EXPLAIN without ANALYZE, SHOW, TABLE, VALUES) on stdin, stopped after ${config.timeoutSeconds} s, at most ${config.maxRows} rows shown. When a fact you need lives only in production data, query it yourself — small and bounded (LIMIT, indexed filters, EXISTS; never a full scan of a huge table) — record the query and its result in the change log, and don't ask the operator for it.`;
}
