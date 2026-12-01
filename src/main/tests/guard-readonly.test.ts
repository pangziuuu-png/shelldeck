import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSql } from '../guard';

/** Write / danger forms found in the 2026-12-01 security review that used to pass as reads. */
const WRITES: [string, boolean][] = [
  ["SELECT 1 INTO DUMPFILE '/tmp/x'", true],
  ["select * into outfile '/tmp/x' from t", true],
  ["select load_file('/etc/passwd')", true],
  ['SET GLOBAL read_only=0', true],
  ['set @@global.max_connections=1', true],
  ['SET PERSIST max_connections=1', true],
  ['SET SESSION TRANSACTION READ WRITE', true],
  ['SET TRANSACTION READ WRITE', true],
  ['set transaction_read_only=0', true],
  ['SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', true],
  ['SET default_transaction_read_only = off', true],
  ['SET ROLE admin', true],
  ['SET SESSION AUTHORIZATION postgres', true],
  ["select pg_terminate_backend(123)", true],
  ["select pg_reload_conf()", true],
  ["select lo_import('/etc/passwd')", true],
  ["select pg_read_file('/etc/passwd')", true],
  ['SET foreign_key_checks=0', false],
  ['SELECT * FROM t FOR UPDATE', false],
  ['select * from t lock in share mode', false],
  ["select nextval('s')", false],
  ["select set_config('x','y',false)", false],
  ['select * into tmp_t from t', false],
  ['select x into @v from t', false],
  // A harmless first statement does not hide a later one.
  ['SET NAMES utf8; SET GLOBAL read_only=0', true],
];

const READS = [
  'SELECT 1', 'select * from t where x = 1', 'SHOW PROCESSLIST', 'EXPLAIN select 1', 'USE `linglong`;',
  'SET NAMES utf8mb4', 'SET @a = 1', "set time_zone='+8:00'", 'SET search_path TO "app";', 'SET statement_timeout = 5000',
  'set session sql_select_limit = 100', 'WITH a AS (select 1) SELECT * FROM a', "select 'for update' as x", '-- for update\nselect 1',
  "select 'load_file(1)' from dual", 'select sleep(1)',
];

for (const [sql, danger] of WRITES) {
  test(`read-only blocks: ${sql}`, () => {
    const v = checkSql(sql);
    assert.equal(v.write, true, `${sql} must count as a write`);
    assert.equal(v.danger, danger, `${sql} danger flag`);
    assert.ok(v.reason);
  });
}

test('reads that must keep working on read-only connections', () => {
  for (const sql of READS) assert.equal(checkSql(sql).write, false, sql);
});
