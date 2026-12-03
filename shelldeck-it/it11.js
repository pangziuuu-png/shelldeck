// Integration test: table designer DDL (create / alter / drop / truncate / create db) on real MySQL and PostgreSQL.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api, GuardBlocked } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack || e.message}`); }
}
const col = (c) => ({ notNull: false, pk: false, autoInc: false, ...c });

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it11-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  api.saveProject({ name: 'IT11' });
  const prod = store.data.envs.find((e) => e.kind === 'prod');
  const test = store.data.envs.find((e) => e.kind === 'test');
  const base = { id: '', host: '127.0.0.1', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, readOnly: false };
  const my = api.saveConnection({ ...base, envId: test.id, name: 'my-test', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
  const myProd = api.saveConnection({ ...base, envId: prod.id, name: 'my-prod', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
  const myRo = api.saveConnection({ ...base, envId: test.id, name: 'my-ro', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', readOnly: true }, '');
  const pg = api.saveConnection({ ...base, envId: test.id, name: 'pg-test', type: 'pg', port: ports.pg, username: 'postgres', database: 'postgres' }, 'pg');

  const sid = (await api.openSession(my.id)).sid;
  const T = `it11_rule_${Date.now()}`;
  const spec = {
    name: T, comment: '告警规则', engine: 'InnoDB', charset: 'utf8mb4', collation: 'utf8mb4_general_ci',
    columns: [
      col({ name: 'id', type: 'BIGINT', pk: true, autoInc: true, notNull: true, comment: '主键' }),
      col({ name: 'camera_id', type: 'VARCHAR', length: '32', notNull: true, comment: '摄像头' }),
      col({ name: 'rule_type', type: 'VARCHAR', length: '16', default: 'INTRUSION' }),
      col({ name: 'threshold', type: 'DECIMAL', length: '5,2', default: '0.80' }),
      col({ name: 'created_at', type: 'DATETIME', notNull: true, default: 'CURRENT_TIMESTAMP' }),
    ],
    indexes: [{ name: 'idx_camera', columns: ['camera_id'], unique: false }],
  };

  await t('MySQL：新建表，字段、默认值、注释、索引都生效', async () => {
    const r = await api.sqlApplyTable(sid, 'shop', spec, undefined);
    assert.equal(r.sql.length, 1);
    const cols = await api.sqlColumns(sid, 'shop', T);
    assert.deepEqual(cols.map((c) => c.name), ['id', 'camera_id', 'rule_type', 'threshold', 'created_at']);
    assert.equal(cols[1].comment, '摄像头');
    await api.sqlRun(sid, `INSERT INTO ${T} (camera_id) VALUES ('CAM-1')`);
    const row = (await api.sqlRun(sid, `SELECT rule_type, threshold FROM ${T}`))[0].rows[0];
    assert.deepEqual(row, ['INTRUSION', '0.80']);
    assert.ok((await api.sqlIndexes(sid, 'shop', T)).find((i) => i.name === 'idx_camera'));
  });

  await t('MySQL：读回表结构给「设计表」用', async () => {
    const s = await api.sqlTableSpec(sid, 'shop', T);
    assert.equal(s.comment, '告警规则');
    assert.equal(s.columns[0].autoInc, true);
    assert.equal(s.columns[1].length, '32');
    assert.equal(s.columns[2].default, "'INTRUSION'");
    assert.deepEqual(s.indexes, [{ name: 'idx_camera', columns: ['camera_id'], unique: false }]);
    // Loading and saving with no edits must be a no-op.
    assert.deepEqual((await api.sqlPlanTable(sid, 'shop', s, s)).sql, []);
  });

  await t('MySQL：设计表——改长度、改名、加字段、调顺序；删字段需要确认', async () => {
    const before = await api.sqlTableSpec(sid, 'shop', T);
    const after = JSON.parse(JSON.stringify(before));
    after.columns[1].length = '64';
    after.columns[2].name = 'type';
    after.columns.splice(3, 0, col({ name: 'enabled', type: 'TINYINT', length: '1', notNull: true, default: '1' }));
    after.columns = after.columns.filter((c) => c.name !== 'threshold');
    after.indexes[0].unique = true;
    await assert.rejects(api.sqlApplyTable(sid, 'shop', after, before), (e) => e instanceof GuardBlocked, 'dropping a column needs confirm');
    await api.sqlApplyTable(sid, 'shop', after, before, 'my-test');
    const cols = await api.sqlColumns(sid, 'shop', T);
    assert.deepEqual(cols.map((c) => c.name), ['id', 'camera_id', 'type', 'enabled', 'created_at']);
    assert.equal(cols[1].type, 'varchar(64)');
    assert.equal((await api.sqlRun(sid, `SELECT type, enabled FROM ${T}`))[0].rows[0].join(), 'INTRUSION,1', 'data kept through rename');
    assert.equal((await api.sqlIndexes(sid, 'shop', T)).find((i) => i.name === 'idx_camera').unique, true);
  });

  await t('MySQL：生产环境建表要输入连接名；只读连接不能建表', async () => {
    const ps = (await api.openSession(myProd.id)).sid;
    const s2 = { ...spec, name: T + '_p', indexes: [] };
    await assert.rejects(api.sqlApplyTable(ps, 'shop', s2, undefined), (e) => e instanceof GuardBlocked && !e.readOnly);
    await api.sqlApplyTable(ps, 'shop', s2, undefined, 'my-prod');
    const rs = (await api.openSession(myRo.id)).sid;
    await assert.rejects(api.sqlApplyTable(rs, 'shop', { ...spec, name: T + '_r' }, undefined, 'my-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.sqlObjectOp(rs, 'dropTable', 'shop', T + '_p', 'my-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await api.sqlObjectOp(ps, 'dropTable', 'shop', T + '_p', 'my-prod');
  });

  await t('MySQL：清空表、删除表都要确认', async () => {
    await assert.rejects(api.sqlObjectOp(sid, 'truncate', 'shop', T), (e) => e instanceof GuardBlocked);
    await api.sqlObjectOp(sid, 'truncate', 'shop', T, 'my-test');
    assert.equal(Number((await api.sqlRun(sid, `SELECT COUNT(*) FROM ${T}`))[0].rows[0][0]), 0);
    await assert.rejects(api.sqlObjectOp(sid, 'dropTable', 'shop', T), (e) => e instanceof GuardBlocked);
    await api.sqlObjectOp(sid, 'dropTable', 'shop', T, 'my-test');
    assert.ok(!(await api.sqlObjects(sid, 'shop')).find((o) => o.name === T));
  });

  await t('MySQL：新建库、删除库', async () => {
    const D = `it11db_${Date.now()}`;
    await api.sqlObjectOp(sid, 'createDb', D);
    assert.ok((await api.sqlDatabases(sid)).find((d) => d.name === D));
    await assert.rejects(api.sqlObjectOp(sid, 'dropDb', D), (e) => e instanceof GuardBlocked);
    await api.sqlObjectOp(sid, 'dropDb', D, undefined, 'my-test');
    assert.ok(!(await api.sqlDatabases(sid)).find((d) => d.name === D));
  });

  await t('MySQL：恶意字段名 / 默认值不会变成 SQL', async () => {
    const X = `it11_x_${Date.now()}`;
    await api.sqlApplyTable(sid, 'shop', { name: X, columns: [col({ name: 'id', type: 'INT', pk: true, notNull: true }), col({ name: 'a`;DROP TABLE t;--', type: 'VARCHAR', length: '64', default: "x'); DROP TABLE t; --" })], indexes: [] }, undefined);
    const cols = await api.sqlColumns(sid, 'shop', X);
    assert.equal(cols[1].name, 'a`;DROP TABLE t;--');
    await api.sqlRun(sid, `INSERT INTO ${X} (id) VALUES (1)`);
    assert.equal((await api.sqlRun(sid, `SELECT \`a\`\`;DROP TABLE t;--\` FROM ${X}`))[0].rows[0][0], "x'); DROP TABLE t; --");
    await api.sqlObjectOp(sid, 'dropTable', 'shop', X, 'my-test');
  });

  // ---------- PostgreSQL ----------
  const psid = (await api.openSession(pg.id)).sid;
  await api.sqlRun(psid, 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE');
  const PT = `it11_gate_${Date.now()}`;
  await t('PG：新建表（identity 主键、注释、索引）并读回', async () => {
    await api.sqlApplyTable(psid, 'public', {
      name: PT, comment: '闸机',
      columns: [col({ name: 'id', type: 'BIGINT', pk: true, autoInc: true, notNull: true, comment: '主键' }), col({ name: 'gate', type: 'VARCHAR', length: '32', notNull: true, default: 'NORTH', comment: '闸机名' }), col({ name: 'at', type: 'TIMESTAMPTZ', default: 'CURRENT_TIMESTAMP' })],
      indexes: [{ name: `${PT}_gate_idx`, columns: ['gate'], unique: false }],
    }, undefined);
    await api.sqlRun(psid, `INSERT INTO ${PT} DEFAULT VALUES`);
    assert.equal((await api.sqlRun(psid, `SELECT id, gate FROM ${PT}`))[0].rows[0].join(), '1,NORTH');
    const s = await api.sqlTableSpec(psid, 'public', PT);
    assert.equal(s.comment, '闸机');
    assert.equal(s.columns[0].autoInc, true);
    assert.equal(s.columns[1].type, 'VARCHAR');
    assert.equal(s.columns[1].length, '32');
    assert.equal(s.columns[1].comment, '闸机名');
    assert.deepEqual((await api.sqlPlanTable(psid, 'public', s, s)).sql, [], 'no-op round trip');
  });

  await t('PG：设计表——改名、改类型长度、改默认值、加字段', async () => {
    const before = await api.sqlTableSpec(psid, 'public', PT);
    const after = JSON.parse(JSON.stringify(before));
    after.columns[1].name = 'gate_name';
    after.columns[1].length = '64';
    after.columns[1].default = 'EAST';
    after.columns.push(col({ name: 'passed', type: 'BOOLEAN', notNull: true, default: 'TRUE' }));
    await api.sqlApplyTable(psid, 'public', after, before);
    const cols = await api.sqlColumns(psid, 'public', PT);
    assert.deepEqual(cols.map((c) => c.name), ['id', 'gate_name', 'at', 'passed']);
    assert.equal(cols[1].type, 'character varying(64)');
    await api.sqlRun(psid, `INSERT INTO ${PT} DEFAULT VALUES`);
    assert.equal((await api.sqlRun(psid, `SELECT gate_name, passed FROM ${PT} ORDER BY id DESC LIMIT 1`))[0].rows[0].join(), 'EAST,true');
  });

  await t('PG：删除表', async () => {
    await api.sqlObjectOp(psid, 'dropTable', 'public', PT, 'pg-test');
    assert.ok(!(await api.sqlObjects(psid, 'public')).find((o) => o.name === PT));
  });

  api.closeAll();
  console.log('\n=== ShellDeck 建表 / 设计表 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
