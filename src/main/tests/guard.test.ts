import test from 'node:test';
import assert from 'node:assert/strict';
import { checkSql, checkRedis, checkShell, tokenizeRedis, splitStatements } from '../guard';
import { enforce, GuardBlocked } from '../api';
import type { Connection } from '../types';

const danger = (v: { danger: boolean }) => v.danger;
const write = (v: { write: boolean }) => v.write;

test('SQL reads are safe', () => {
  for (const s of [
    'SELECT * FROM t',
    'select count(*) from t where id = 1',
    'SHOW TABLES',
    'EXPLAIN SELECT 1',
    'WITH x AS (SELECT 1) SELECT * FROM x',
    "SELECT 'DROP TABLE t' AS s",
    '-- DROP TABLE t\nSELECT 1',
    '/* DELETE FROM t */ SELECT 1',
  ]) {
    const v = checkSql(s);
    assert.equal(v.write, false, s);
    assert.equal(v.danger, false, s);
  }
});

test('SQL destructive statements are danger', () => {
  for (const s of [
    'DROP TABLE t',
    'drop database prod',
    'TRUNCATE t',
    'DELETE FROM t',
    'UPDATE t SET a = 1',
    'ALTER TABLE t DROP COLUMN a',
    'SELECT 1; DROP TABLE t',
    "UPDATE t SET note = 'where'",
    'WITH x AS (SELECT 1) DELETE FROM t',
  ]) {
    assert.ok(danger(checkSql(s)), s);
  }
});

test('SQL writes with WHERE are write but not danger', () => {
  for (const s of ['DELETE FROM t WHERE id = 1', 'UPDATE t SET a = 1 WHERE id = 2', 'INSERT INTO t VALUES (1)', 'CREATE TABLE t (a int)']) {
    const v = checkSql(s);
    assert.ok(write(v), s);
    assert.ok(!danger(v), s);
  }
});

test('splitStatements respects quotes', () => {
  assert.deepEqual(splitStatements("SELECT 'a;b'; SELECT 2;"), ["SELECT 'a;b'", 'SELECT 2']);
});

test('Redis classification', () => {
  assert.ok(danger(checkRedis(['flushall'])));
  assert.ok(danger(checkRedis(['FLUSHDB'])));
  assert.ok(danger(checkRedis(['KEYS', '*'])));
  assert.ok(!write(checkRedis(['KEYS', '*'])), 'KEYS is a read');
  assert.ok(danger(checkRedis(['config', 'set', 'maxmemory', '1'])));
  assert.ok(!write(checkRedis(['CONFIG', 'GET', 'maxmemory'])));
  assert.ok(write(checkRedis(['CLIENT', 'KILL', 'ID', '1'])));
  assert.ok(!write(checkRedis(['CLIENT', 'LIST'])));
  assert.ok(!write(checkRedis(['GET', 'a'])));
  assert.ok(!write(checkRedis(['HGETALL', 'a'])));
  assert.ok(write(checkRedis(['SET', 'a', '1'])));
  assert.ok(write(checkRedis(['DEL', 'a'])));
  assert.ok(write(checkRedis(['EVAL', 'return 1', '0'])), 'unknown commands default to write');
});

test('Redis tokenizer', () => {
  assert.deepEqual(tokenizeRedis('SET k "hello world"'), ['SET', 'k', 'hello world']);
  assert.deepEqual(tokenizeRedis("SET k 'a b'"), ['SET', 'k', 'a b']);
  assert.deepEqual(tokenizeRedis('SET k "a\\"b\\n"'), ['SET', 'k', 'a"b\n']);
  assert.deepEqual(tokenizeRedis('  GET   k  '), ['GET', 'k']);
  assert.throws(() => tokenizeRedis('SET k "oops'));
});

test('Shell danger detection', () => {
  for (const s of ['rm -rf /', 'sudo rm -rf /var/www', 'rm -fr ./build', 'mkfs.ext4 /dev/sdb', 'dd if=/dev/zero of=/dev/sda', 'reboot', 'shutdown -h now', 'systemctl stop sshd', 'iptables -F']) {
    assert.ok(danger(checkShell(s)), s);
  }
  for (const s of ['ls -la', 'rm file.txt', 'rm -r tmpdir', 'df -h', 'grep reboot log.txt', 'systemctl restart nginx', 'echo shutdown']) {
    assert.ok(!danger(checkShell(s)), s);
  }
});

function conn(p: Partial<Connection>): Connection {
  return { id: '1', envId: 'e', name: 'redis-prod', type: 'redis', host: 'h', port: 1, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...p };
}

test('enforce: read-only blocks writes regardless of confirmation', () => {
  const c = conn({ readOnly: true });
  assert.throws(() => enforce(c, checkRedis(['SET', 'a', '1']), 'redis-prod'), (e: any) => e instanceof GuardBlocked && e.readOnly);
  assert.doesNotThrow(() => enforce(c, checkRedis(['GET', 'a'])));
  // KEYS is a read but still danger; read-only does not exempt from confirmation.
  assert.throws(() => enforce(c, checkRedis(['KEYS', '*'])), (e: any) => e instanceof GuardBlocked && !e.readOnly);
});

test('enforce: danger requires the exact connection name', () => {
  const c = conn({});
  const v = checkRedis(['FLUSHDB']);
  assert.throws(() => enforce(c, v));
  assert.throws(() => enforce(c, v, 'redis'));
  assert.doesNotThrow(() => enforce(c, v, 'redis-prod'));
  assert.doesNotThrow(() => enforce(conn({ confirmDanger: false }), v));
});
