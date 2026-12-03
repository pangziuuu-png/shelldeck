// Integration test: Navicat-style SQL backend (catalog, paging, grid edits) on MySQL and PostgreSQL.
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

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it10-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  api.saveProject({ name: 'IT10' });
  const prod = store.data.envs.find((e) => e.kind === 'prod');
  const test = store.data.envs.find((e) => e.kind === 'test');
  const base = { id: '', host: '127.0.0.1', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
  const my = api.saveConnection({ ...base, envId: prod.id, name: 'my-prod', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', readOnly: false }, '');
  const myTest = api.saveConnection({ ...base, envId: test.id, name: 'my-test', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', readOnly: false }, '');
  const myRo = api.saveConnection({ ...base, envId: prod.id, name: 'my-ro', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', readOnly: true }, '');
  const pg = api.saveConnection({ ...base, envId: test.id, name: 'pg-test', type: 'pg', port: ports.pg, username: 'postgres', database: 'postgres', readOnly: false }, 'pg');

  const T = `it10_dev_${Date.now()}`;
  const sid = (await api.openSession(my.id)).sid;
  const tsid = (await api.openSession(myTest.id)).sid;
  await api.sqlRun(sid, `CREATE TABLE ${T} (id INT PRIMARY KEY AUTO_INCREMENT, device_id VARCHAR(32) NOT NULL COMMENT '设备编号', area VARCHAR(16), status VARCHAR(64) DEFAULT 'ONLINE', KEY idx_area (area))`, 'my-prod');
  const vals = Array.from({ length: 45 }, (_, i) => `('D-${i}', '${['A区', 'B区', 'C区'][i % 3]}', '${i % 5 ? 'ONLINE' : 'OFFLINE'}')`).join(',');
  await api.sqlRun(sid, `INSERT INTO ${T} (device_id, area, status) VALUES ${vals}`, 'my-prod');

  await t('MySQL：库列表含表数，系统库有标记', async () => {
    const dbs = await api.sqlDatabases(sid);
    const shop = dbs.find((d) => d.name === 'shop');
    assert.ok(shop && shop.tables >= 1 && !shop.system);
    assert.equal(dbs.find((d) => d.name === 'mysql')?.system, true);
  });

  await t('MySQL：表、字段、主键、注释、索引', async () => {
    const objs = await api.sqlObjects(sid, 'shop');
    assert.ok(objs.find((o) => o.name === T && o.kind === 'table'));
    const cols = await api.sqlColumns(sid, 'shop', T);
    assert.deepEqual(cols.map((c) => c.name), ['id', 'device_id', 'area', 'status']);
    assert.equal(cols[0].key, true);
    assert.equal(cols[1].comment, '设备编号');
    const idx = await api.sqlIndexes(sid, 'shop', T);
    assert.ok(idx.find((i) => i.primary) && idx.find((i) => i.name === 'idx_area' && i.columns[0] === 'area'));
    assert.match(await api.sqlDdl(sid, 'shop', T), /CREATE TABLE/);
  });

  await t('MySQL：分页、WHERE、排序、总数', async () => {
    const p1 = await api.sqlTableData(sid, 'shop', T, { page: 1, size: 20 });
    assert.equal(p1.rows.length, 20);
    assert.equal(p1.total, 45);
    const p3 = await api.sqlTableData(sid, 'shop', T, { page: 3, size: 20 });
    assert.equal(p3.rows.length, 5);
    const f = await api.sqlTableData(sid, 'shop', T, { where: "status = 'OFFLINE' AND area LIKE 'A%'", order: 'id DESC', page: 1, size: 50 });
    assert.equal(f.total, 3);
    assert.ok(Number(f.rows[0][0]) > Number(f.rows[1][0]), 'desc order');
  });

  await t('MySQL：过滤条件不能串第二条语句', async () => {
    await assert.rejects(api.sqlTableData(sid, 'shop', T, { where: `1=1; DROP TABLE ${T}`, page: 1, size: 10 }), /分号/);
    await assert.rejects(api.sqlTableData(sid, 'shop', T, { where: '1=1 -- x', page: 1, size: 10 }), /注释/);
  });

  await t('MySQL：按主键修改；生产环境要输入连接名；值是参数绑定的', async () => {
    const edits = [{ pk: { id: 1 }, set: { status: "OK'; DROP TABLE x; --", area: null } }];
    const plan = await api.sqlPlanEdits(sid, 'shop', T, edits, [], []);
    assert.match(plan[0], /WHERE `id` = 1$/);
    await assert.rejects(api.sqlApplyEdits(sid, 'shop', T, edits, [], []), (e) => e instanceof GuardBlocked);
    const r = await api.sqlApplyEdits(sid, 'shop', T, edits, [], [], 'my-prod');
    assert.deepEqual(r, [1]);
    const row = (await api.sqlRun(sid, `SELECT status, area FROM ${T} WHERE id = 1`))[0].rows[0];
    assert.deepEqual(row, ["OK'; DROP TABLE x; --", null]);
  });

  await t('MySQL：测试环境修改不需要确认；新增和删除行', async () => {
    await api.sqlApplyEdits(tsid, 'shop', T, [{ pk: { id: 2 }, set: { status: 'X' } }], [], []);
    const ins = await api.sqlApplyEdits(tsid, 'shop', T, [], [{ device_id: 'NEW-1', area: 'Z区' }], []);
    assert.deepEqual(ins, [1]);
    await assert.rejects(api.sqlApplyEdits(tsid, 'shop', T, [], [], [{ id: 3 }]), (e) => e instanceof GuardBlocked, 'delete needs confirm even on test');
    await api.sqlApplyEdits(tsid, 'shop', T, [], [], [{ id: 3 }], 'my-test');
    const n = (await api.sqlRun(tsid, `SELECT COUNT(*) FROM ${T}`))[0].rows[0][0];
    assert.equal(Number(n), 45);
    const z = (await api.sqlRun(tsid, `SELECT status FROM ${T} WHERE device_id = 'NEW-1'`))[0].rows[0][0];
    assert.equal(z, 'ONLINE', 'default applied');
  });

  await t('MySQL：不能改主键、不能改不存在的列；没主键的表不能直接编辑', async () => {
    await assert.rejects(api.sqlPlanEdits(tsid, 'shop', T, [{ pk: { id: 1 }, set: { id: 99 } }], [], []), /主键/);
    await assert.rejects(api.sqlPlanEdits(tsid, 'shop', T, [{ pk: { id: 1 }, set: { nope: 1 } }], [], []), /列不存在/);
    const NP = T + '_nopk';
    await api.sqlRun(tsid, `CREATE TABLE ${NP} (a INT, b INT)`);
    await assert.rejects(api.sqlPlanEdits(tsid, 'shop', NP, [{ pk: {}, set: { b: 1 } }], [], []), /没有主键/);
    await api.sqlRun(tsid, `DROP TABLE ${NP}`, 'my-test');
  });

  await t('MySQL：一批修改是一个事务，有一条失败就全部回滚', async () => {
    const before = (await api.sqlRun(tsid, `SELECT status FROM ${T} WHERE id = 4`))[0].rows[0][0];
    await assert.rejects(api.sqlApplyEdits(tsid, 'shop', T, [{ pk: { id: 4 }, set: { status: 'CHG' } }, { pk: { id: 5 }, set: { device_id: null } }], [], []));
    const after = (await api.sqlRun(tsid, `SELECT status FROM ${T} WHERE id = 4`))[0].rows[0][0];
    assert.equal(after, before, 'rolled back');
  });

  await t('MySQL：只读连接不能提交修改', async () => {
    const r = (await api.openSession(myRo.id)).sid;
    await assert.rejects(api.sqlApplyEdits(r, 'shop', T, [{ pk: { id: 6 }, set: { status: 'Q' } }], [], [], 'my-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    assert.ok((await api.sqlTableData(r, 'shop', T, { page: 1, size: 5 })).rows.length === 5, 'reads ok');
    api.closeSession(r);
  });

  // ---------- PostgreSQL ----------
  const psid = (await api.openSession(pg.id)).sid;
  await api.sqlRun(psid, 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE');
  const PT = `it10_gate_${Date.now()}`;
  await api.sqlRun(psid, `CREATE TABLE ${PT} (id serial primary key, gate text not null, passed boolean default true, at timestamptz default now(), d date)`);
  await api.sqlRun(psid, `COMMENT ON COLUMN ${PT}.gate IS '闸机'`);
  await api.sqlRun(psid, `INSERT INTO ${PT} (gate, at, d) VALUES ('北门', '2026-11-24 02:00:00+00', '2026-11-24'), ('东门', now(), '2026-11-23')`);

  await t('PG：schema 列表、表、字段、主键、注释', async () => {
    const dbs = await api.sqlDatabases(psid);
    assert.ok(dbs.find((d) => d.name === 'public' && !d.system));
    assert.equal(dbs.find((d) => d.name === 'pg_catalog')?.system, true);
    const cols = await api.sqlColumns(psid, 'public', PT);
    assert.deepEqual(cols.map((c) => c.name), ['id', 'gate', 'passed', 'at', 'd']);
    assert.equal(cols[0].key, true);
    assert.equal(cols[1].comment, '闸机');
    assert.match(await api.sqlDdl(psid, 'public', PT), /CREATE TABLE "public"\."it10_gate_\d+"[\s\S]*PRIMARY KEY \("id"\)/);
  });

  await t('PG：时间按本机时区显示，date 不偏移', async () => {
    const p = await api.sqlTableData(psid, 'public', PT, { order: 'id', page: 1, size: 10 });
    const at = p.rows[0][p.columns.indexOf('at')];
    const want = new Date('2026-11-24T02:00:00Z');
    const pad = (n) => String(n).padStart(2, '0');
    assert.equal(at, `${want.getFullYear()}-${pad(want.getMonth() + 1)}-${pad(want.getDate())} ${pad(want.getHours())}:00:00`);
    assert.equal(p.rows[0][p.columns.indexOf('d')], '2026-11-24');
  });

  await t('PG：按主键修改，值用 $n 参数', async () => {
    const plan = await api.sqlPlanEdits(psid, 'public', PT, [{ pk: { id: 1 }, set: { gate: "北门'2" } }], [], []);
    assert.match(plan[0], /UPDATE "public"\."it10_gate_\d+" SET "gate" = '北门''2' WHERE "id" = 1/);
    await api.sqlApplyEdits(psid, 'public', PT, [{ pk: { id: 1 }, set: { gate: "北门'2" } }], [], []);
    assert.equal((await api.sqlRun(psid, `SELECT gate FROM ${PT} WHERE id = 1`))[0].rows[0][0], "北门'2");
  });

  await api.sqlRun(psid, `DROP TABLE ${PT}`, 'pg-test');
  await api.sqlRun(sid, `DROP TABLE ${T}`, 'my-prod');
  api.closeAll();
  console.log('\n=== ShellDeck SQL（Navicat 式）测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
