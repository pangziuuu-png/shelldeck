import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUpdates, buildInsert, buildDeleteRows, checkFilter, quoteIdent, ColInfo } from '../drivers/sqlmeta';
import { localTs } from '../drivers/sql';

const cols: ColInfo[] = [
  { name: 'id', type: 'bigint', nullable: false, key: true, default: null, comment: '', extra: '' },
  { name: 'status', type: 'varchar(8)', nullable: true, key: false, default: null, comment: '', extra: '' },
  { name: 'remark', type: 'varchar(64)', nullable: true, key: false, default: null, comment: '', extra: '' },
];

test('identifiers are quoted and quote chars doubled', () => {
  assert.equal(quoteIdent('mysql', 'a`b'), '`a``b`');
  assert.equal(quoteIdent('pg', 'a"b'), '"a""b"');
  assert.throws(() => quoteIdent('pg', ''));
});

test('updates are keyed by primary key with bound values', () => {
  const [u] = buildUpdates('mysql', 'park', 't_device', cols, [{ pk: { id: 1031 }, set: { status: 'ONLINE', remark: "it's ok" } }]);
  assert.equal(u.sql, 'UPDATE `park`.`t_device` SET `status` = ?, `remark` = ? WHERE `id` = ?');
  assert.deepEqual(u.params, ['ONLINE', "it's ok", 1031]);
  assert.match(u.preview, /'it''s ok'/);
  const [p] = buildUpdates('pg', 'public', 't', cols, [{ pk: { id: 7 }, set: { status: null } }]);
  assert.equal(p.sql, 'UPDATE "public"."t" SET "status" = $1 WHERE "id" = $2');
});

test('edits are refused without a primary key, on key columns, or on unknown columns', () => {
  const noPk = cols.map((c) => ({ ...c, key: false }));
  assert.throws(() => buildUpdates('mysql', 'd', 't', noPk, [{ pk: {}, set: { status: 'x' } }]), /没有主键/);
  assert.throws(() => buildUpdates('mysql', 'd', 't', cols, [{ pk: { id: 1 }, set: { id: 2 } }]), /主键列/);
  assert.throws(() => buildUpdates('mysql', 'd', 't', cols, [{ pk: { id: 1 }, set: { 'x`; DROP TABLE t; --': 1 } }]), /列不存在/);
  assert.throws(() => buildUpdates('mysql', 'd', 't', cols, [{ pk: {}, set: { status: 'x' } }]), /缺少主键/);
});

test('insert and delete builders', () => {
  const i = buildInsert('pg', 's', 't', cols, { status: 'NEW' });
  assert.equal(i.sql, 'INSERT INTO "s"."t" ("status") VALUES ($1)');
  const [d] = buildDeleteRows('mysql', 'd', 't', cols, [{ id: 5 }]);
  assert.equal(d.sql, 'DELETE FROM `d`.`t` WHERE `id` = ?');
});

test('filters reject statement chaining and writes', () => {
  assert.doesNotThrow(() => checkFilter("status = 'a;b' AND area LIKE 'A%'", 'last_seen DESC'));
  assert.throws(() => checkFilter('1=1; DROP TABLE t', ''), /分号/);
  assert.throws(() => checkFilter('1=1 -- x', ''), /注释/);
  assert.throws(() => checkFilter('', 'id; DELETE FROM t'), /分号/);
});

test('timestamps are shown in local time', () => {
  const d = new Date(2026, 10, 24, 10, 4, 17);
  assert.equal(localTs(d), '2026-11-24 10:04:17');
});
