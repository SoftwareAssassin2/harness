// db:query's guard (src/agent-cli/db/sql-guard.js): only a single read
// statement reaches a project's production-query tool; anything else is
// refused, saying what and why.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkSql, lex } from '../../src/agent-cli/db/sql-guard.js';

const allowed = sql => { const r = checkSql(sql); assert.equal(r.ok, true, `${sql}: ${r.reason}`); return r; };
const refused = (sql, why) => { const r = checkSql(sql); assert.equal(r.ok, false, `${sql} was allowed`); if (why) assert.match(r.reason, why, sql); return r; };

test('a single read statement is allowed: SELECT, WITH … SELECT, EXPLAIN without ANALYZE, SHOW, TABLE, VALUES, parenthesised, a trailing ";" or comment', () => {
  for (const sql of [
    'SELECT 1',
    'select id, status from orders where id = 42 limit 10;',
    '  SELECT count(*) FROM rules r WHERE EXISTS (SELECT 1 FROM rows x WHERE x.rule_id = r.id) ;;  ',
    'WITH recent AS (SELECT * FROM job_runs WHERE started_at > now() - interval \'1 day\') SELECT status, count(*) FROM recent GROUP BY 1',
    'EXPLAIN SELECT * FROM orders WHERE id = 1',
    'EXPLAIN (FORMAT JSON, COSTS true) SELECT 1',
    'SHOW statement_timeout',
    'TABLE small_lookup',
    'VALUES (1, \'a\'), (2, \'b\')',
    '(SELECT 1) UNION (SELECT 2)',
    '-- why: the nightly pass\nSELECT max(finished_at) FROM job_runs /* the scheduler\'s table */',
    'SELECT replace(name, \'a\', \'b\'), lower(code)::text FROM items LIMIT 5',
  ]) allowed(sql);
});

test('a write keyword inside a string literal, a dollar-quoted string or a quoted identifier is no keyword; a quoted column name passes', () => {
  allowed("SELECT * FROM audit WHERE action = 'DELETE; DROP TABLE x' LIMIT 5");
  allowed("SELECT E'it\\'s an update; really' AS note");
  allowed('SELECT $q$INSERT INTO t VALUES (1)$q$ AS text');
  allowed('SELECT "comment", "set", "load" FROM notes LIMIT 3');
  allowed("SELECT 'a''b' AS quoted");
});

test('every write, lock, session or server change is refused, naming the word', () => {
  for (const [sql, word] of [
    ['INSERT INTO t VALUES (1)', /INSERT/],
    ['UPDATE t SET a = 1', /UPDATE/],
    ['DELETE FROM t', /DELETE/],
    ['MERGE INTO t USING s ON true WHEN MATCHED THEN DELETE', /MERGE/],
    ['TRUNCATE t', /TRUNCATE/],
    ['ALTER TABLE t ADD c int', /ALTER/],
    ['CREATE TABLE t (a int)', /CREATE/],
    ['DROP TABLE t', /DROP/],
    ['GRANT SELECT ON t TO u', /GRANT/],
    ['REVOKE SELECT ON t FROM u', /REVOKE/],
    ['COPY t TO \'/tmp/x\'', /COPY/],
    ['CALL do_it()', /CALL/],
    ['DO $$ BEGIN PERFORM 1; END $$', /DO/],
    ['SET statement_timeout = 0', /SET/],
    ['LOCK TABLE t', /LOCK/],
    ['VACUUM t', /VACUUM/],
    ['REFRESH MATERIALIZED VIEW v', /REFRESH/],
    ['COMMENT ON TABLE t IS \'x\'', /COMMENT/],
    ['BEGIN', /BEGIN/],
  ]) refused(sql, word);
});

test('a write hidden in a read statement is refused: a data-modifying CTE, SELECT INTO, EXPLAIN ANALYZE, row locks, RETURNING', () => {
  refused('WITH gone AS (DELETE FROM t RETURNING *) SELECT * FROM gone', /DELETE is not allowed/);
  refused('SELECT * INTO new_table FROM t', /INTO is not allowed .*SELECT … INTO creates a table/);
  refused('EXPLAIN ANALYZE SELECT * FROM t', /ANALYZE is not allowed .*runs the statement/);
  refused('EXPLAIN (ANALYZE, BUFFERS) SELECT 1', /ANALYZE/);
  refused('EXPLAIN (analyse) SELECT 1', /ANALYSE/);
  refused('EXPLAIN UPDATE t SET a = 1', /UPDATE/);
  refused('SELECT * FROM t FOR UPDATE', /UPDATE/);
  refused('SELECT * FROM t FOR SHARE', /FOR SHARE … takes row locks/);
  refused('SELECT * FROM t FOR KEY SHARE', /takes row locks/);
  refused('SELECT * FROM t FOR NO KEY UPDATE', /takes row locks|UPDATE/);
});

test('functions with side effects are refused, bare, schema-qualified or quoted', () => {
  for (const sql of [
    'SELECT pg_terminate_backend(123)',
    'SELECT pg_catalog.pg_cancel_backend(123)',
    'SELECT "pg_terminate_backend"(1)',
    'SELECT set_config(\'statement_timeout\', \'0\', false)',
    'SELECT nextval(\'seq\')',
    'SELECT setval(\'seq\', 1)',
    'SELECT pg_advisory_lock(1)',
    'SELECT pg_try_advisory_xact_lock(1)',
    'SELECT lo_import(\'/etc/passwd\')',
    'SELECT lo_unlink(1)',
    'SELECT * FROM dblink(\'host=x\', \'select 1\') AS t(a int)',
    'SELECT dblink_exec(\'delete from t\')',
    'SELECT query_to_xml(\'delete from t returning 1\', true, true, \'\')',
    'SELECT pg_sleep(600)',
    'SELECT pg_read_file(\'/etc/hosts\')',
    'SELECT pg_reload_conf()',
    'SELECT pg_notify(\'c\', \'x\')',
  ]) refused(sql, /side effects/);
});

test('more than one statement, a psql meta-command, a parameter, or something that does not start as a read is refused', () => {
  refused('SELECT 1; SELECT 2', /more than one statement/);
  refused('SELECT 1; DELETE FROM t', /more than one statement/);
  refused('SELECT 1 \\gexec', /backslash/);
  refused('\\! rm -rf /', /backslash/);
  refused('SELECT * FROM t WHERE id = $1', /parameter/);
  refused('VACUUM', /VACUUM/);
  refused('PREPARE q AS SELECT 1', /starts with PREPARE/);
  refused('', /no SQL statement/);
  refused('  ;  -- nothing\n', /no SQL statement/);
  refused(undefined, /no SQL/);
});

test('what cannot be read safely is refused: an unterminated literal, identifier or comment; a NUL; an oversized text', () => {
  refused("SELECT 'open", /unterminated string literal/);
  refused('SELECT "open', /unterminated quoted identifier/);
  refused('SELECT 1 /* open', /unterminated \/\* comment/);
  refused('SELECT $a$ open', /unterminated \$a\$/);
  refused('SELECT 1\0', /NUL/);
  refused(`SELECT '${'x'.repeat(100_001)}'`, /over 100000 bytes/);
});

test('lex sets literals, quoted identifiers and comments apart from words', () => {
  assert.deepEqual(lex("select /* x */ \"Delete\", 'drop' -- y\n from t").map(t => t.t + (t.v ? `:${t.v}` : '')), ['word:select', 'qident:delete', 'punct:,', 'literal', 'word:from', 'word:t']);
});
