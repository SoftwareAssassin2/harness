// db:query's own guard (query.js): the harness lets an agent run only a single
// read statement against a project's production database, whatever its
// production-query tool does besides (it should force a read-only session and
// a statement timeout too: this guard is the first line, not the only one).
//
//   checkSql(sql) — { ok: true, sql } (the statement, trimmed) or
//   { ok: false, reason } (what was refused and why).
//
// Conservative by design: when unsure, it refuses, and says so. The text is
// first lexed — comments, string literals ('…', E'…', $tag$…$tag$) and quoted
// identifiers ("…") set apart — so a keyword inside a literal never counts,
// and one written as a quoted identifier ("comment", "load") is a name, never
// a keyword. Then, on what is left:
//   - one statement only: no ";" but trailing ones;
//   - no backslash outside a literal (a psql meta-command such as \! or \copy);
//   - it starts (after any opening parentheses) with SELECT, WITH, EXPLAIN,
//     SHOW, TABLE or VALUES;
//   - no word that writes, locks, runs dynamic SQL or changes the session
//     (WRITE_WORDS: INSERT … SET, INTO for SELECT INTO, ANALYZE for EXPLAIN
//     ANALYZE), and no FOR UPDATE / FOR SHARE row locks;
//   - no call of a function with side effects (SIDE_EFFECTS: pg_terminate_backend,
//     pg_cancel_backend, set_config, nextval, the advisory locks, lo_*,
//     dblink*, query_to_xml…), named bare, schema-qualified or quoted.
// A function the project wrote itself can still write: only a read-only
// session (the tool's) stops that.

export const MAX_SQL_BYTES = 100_000;
export const LEADS = new Set(['select', 'with', 'explain', 'show', 'table', 'values']);

// Words that never appear in a read statement: each writes, locks, changes the
// session or the server, runs other SQL, or (INTO, ANALYZE) turns a read into a write.
export const WRITE_WORDS = new Set([
  'insert', 'update', 'delete', 'merge', 'truncate', 'alter', 'create', 'drop', 'grant', 'revoke', 'copy', 'call', 'do',
  'set', 'reset', 'lock', 'vacuum', 'refresh', 'comment', 'security', 'into', 'analyze', 'analyse', 'listen', 'notify',
  'unlisten', 'prepare', 'execute', 'deallocate', 'discard', 'checkpoint', 'cluster', 'reindex', 'import', 'load',
  'begin', 'commit', 'rollback', 'savepoint', 'declare', 'reassign', 'returning',
]);

// Functions with side effects, by exact name or prefix (lower case).
const SIDE_EFFECT_NAMES = new Set([
  'pg_terminate_backend', 'pg_cancel_backend', 'pg_reload_conf', 'pg_rotate_logfile', 'pg_promote', 'pg_sleep',
  'pg_sleep_for', 'pg_sleep_until', 'pg_notify', 'set_config', 'nextval', 'setval', 'txid_current', 'pg_current_xact_id',
  'pg_start_backup', 'pg_stop_backup', 'pg_create_restore_point', 'pg_wal_replay_pause', 'pg_wal_replay_resume',
  'pg_log_backend_memory_contexts', 'pg_import_system_collations', 'query_to_xml', 'query_to_xml_and_xmlschema',
  'query_to_xmlschema', 'cursor_to_xml', 'cursor_to_xmlschema', 'pg_cancel_query', 'pg_switch_xlog',
]);
const SIDE_EFFECT_PREFIXES = ['lo_', 'dblink', 'pg_advisory', 'pg_try_advisory', 'pg_stat_reset', 'pg_replication_', 'pg_create_',
  'pg_drop_', 'pg_file_', 'pg_read_', 'pg_ls_', 'pg_logical_', 'pg_backup_', 'pg_switch_', 'pg_terminate', 'pg_cancel'];
export const sideEffect = name => SIDE_EFFECT_NAMES.has(name) || SIDE_EFFECT_PREFIXES.some(p => name.startsWith(p));

const refuse = reason => ({ ok: false, reason });

// lex(sql) — the statement as tokens: { t: 'word', v } (a bare word, lower
// case), { t: 'qident', v } (a quoted identifier's name, lower case),
// { t: 'literal' }, { t: 'punct', v } (one character); comments dropped.
// Throws (a message) on an unterminated literal, identifier or comment.
export function lex(sql) {
  const tokens = [];
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && sql[i + 1] === '-') { const end = sql.indexOf('\n', i); i = end < 0 ? n : end + 1; continue; }
    if (c === '/' && sql[i + 1] === '*') {
      let depth = 1; i += 2;
      while (i < n && depth) {
        if (sql[i] === '/' && sql[i + 1] === '*') { depth++; i += 2; } else if (sql[i] === '*' && sql[i + 1] === '/') { depth--; i += 2; } else i++;
      }
      if (depth) throw new Error('an unterminated /* comment');
      continue;
    }
    // E'…' (backslash escapes), U&'…', B'…', X'…', N'…' and plain '…' ('' an escaped quote).
    const prefix = /^(?:[eE]|[uU]&|[bB]|[xX]|[nN])'/.exec(sql.slice(i, i + 3));
    if (c === "'" || prefix) {
      const escapes = prefix && /^[eE]/.test(prefix[0]);
      i += prefix ? prefix[0].length : 1;
      for (;;) {
        if (i >= n) throw new Error('an unterminated string literal');
        if (escapes && sql[i] === '\\') { i += 2; continue; }
        if (sql[i] === "'") { if (sql[i + 1] === "'") { i += 2; continue; } i++; break; }
        i++;
      }
      tokens.push({ t: 'literal' });
      continue;
    }
    if (c === '"' || (/[uU]/.test(c) && sql[i + 1] === '&' && sql[i + 2] === '"')) {
      i += c === '"' ? 1 : 3;
      let name = '';
      for (;;) {
        if (i >= n) throw new Error('an unterminated quoted identifier');
        if (sql[i] === '"') { if (sql[i + 1] === '"') { name += '"'; i += 2; continue; } i++; break; }
        name += sql[i++];
      }
      tokens.push({ t: 'qident', v: name.toLowerCase() });
      continue;
    }
    if (c === '$') {
      const tag = /^\$(?:[A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i));
      if (tag) {
        const end = sql.indexOf(tag[0], i + tag[0].length);
        if (end < 0) throw new Error(`an unterminated ${tag[0]} quoted string`);
        i = end + tag[0].length;
        tokens.push({ t: 'literal' });
        continue;
      }
      // $1, a parameter: nothing is bound, so it is refused below as punctuation would not be.
      tokens.push({ t: 'punct', v: '$' }); i++; continue;
    }
    if (/[A-Za-z_\u0080-￿]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$\u0080-￿]/.test(sql[j])) j++;
      tokens.push({ t: 'word', v: sql.slice(i, j).toLowerCase() });
      i = j;
      continue;
    }
    if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(sql[i + 1] ?? ''))) {
      let j = i + 1;
      while (j < n && /[0-9a-zA-Z_.]/.test(sql[j])) j++;
      tokens.push({ t: 'number' });
      i = j;
      continue;
    }
    tokens.push({ t: 'punct', v: c });
    i++;
  }
  return tokens;
}

export function checkSql(input) {
  if (typeof input !== 'string') return refuse('no SQL was given');
  if (Buffer.byteLength(input) > MAX_SQL_BYTES) return refuse(`the SQL is over ${MAX_SQL_BYTES} bytes`);
  if (input.includes('\0')) return refuse('the SQL holds a NUL byte');
  let tokens;
  try { tokens = lex(input); } catch (error) { return refuse(`it could not be read safely: ${error.message}`); }
  // The trailing semicolons go; any other one is a second statement.
  while (tokens.at(-1)?.t === 'punct' && tokens.at(-1).v === ';') tokens.pop();
  if (!tokens.length) return refuse('no SQL statement was given');
  if (tokens.some(t => t.t === 'punct' && t.v === ';')) return refuse('more than one statement: give a single read statement, no ";" between statements');
  if (tokens.some(t => t.t === 'punct' && t.v === '\\')) return refuse('a backslash outside a string literal (a psql meta-command such as \\! or \\copy): not allowed');
  if (tokens.some(t => t.t === 'punct' && t.v === '$')) return refuse('a $n parameter: nothing is bound to it; write the value in');
  const lead = tokens.find(t => !(t.t === 'punct' && t.v === '('));
  if (lead?.t !== 'word' || !LEADS.has(lead.v)) return refuse(`it starts with ${lead?.t === 'word' ? lead.v.toUpperCase() : 'something other than a keyword'}: only a read statement — SELECT, WITH … SELECT, EXPLAIN (without ANALYZE), SHOW, TABLE or VALUES — is allowed`);
  const words = tokens.filter(t => t.t === 'word');
  const bad = words.find(t => WRITE_WORDS.has(t.v));
  if (bad) {
    const why = bad.v === 'into' ? 'SELECT … INTO creates a table'
      : bad.v === 'analyze' || bad.v === 'analyse' ? 'EXPLAIN ANALYZE runs the statement'
      : bad.v === 'returning' ? 'RETURNING belongs to a write'
      : 'it writes, locks, or changes the session or the server';
    return refuse(`${bad.v.toUpperCase()} is not allowed in a read-only query (${why}); a column of that name can be written as a quoted identifier ("${bad.v}")`);
  }
  for (let k = 0; k + 1 < words.length; k++) {
    const pair = `${words[k].v} ${words[k + 1].v}`;
    if (/^for (share|no|key)$/.test(pair)) return refuse(`FOR ${words[k + 1].v.toUpperCase()} … takes row locks: not allowed in a read-only query`);
  }
  // A function call: a word or quoted identifier straight before "(" — its last part, when schema-qualified.
  for (let k = 0; k + 1 < tokens.length; k++) {
    const t = tokens[k];
    if ((t.t === 'word' || t.t === 'qident') && tokens[k + 1].t === 'punct' && tokens[k + 1].v === '(' && sideEffect(t.v))
      return refuse(`${t.v}(…) has side effects (it writes, locks, signals other sessions, sleeps, reads server files or runs other SQL): not allowed`);
  }
  // A quoted identifier naming such a function anywhere (a call through a schema or an operator syntax we did not expect): refused too.
  const quoted = tokens.find(t => t.t === 'qident' && sideEffect(t.v));
  if (quoted) return refuse(`"${quoted.v}" names a function with side effects: not allowed`);
  return { ok: true, sql: input.trim() };
}
