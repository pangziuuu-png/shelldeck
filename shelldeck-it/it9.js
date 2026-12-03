// Integration test: Elasticsearch 7.15 (security on, :19200) and ZooKeeper 3.8 (:12181), direct and via SSH jump.
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api, GuardBlocked } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
const ES_PORT = 19200, ZK_PORT = 12181;
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack || e.message}`); }
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it9-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT9' });
  const prod = store.data.envs.find((e) => e.kind === 'prod');
  const test = store.data.envs.find((e) => e.kind === 'test');
  const jump = api.saveConnection({ id: '', envId: test.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
  const esBase = { id: '', type: 'es', host: '127.0.0.1', port: ES_PORT, username: 'elastic', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, es: { auth: 'basic' } };
  const es = api.saveConnection({ ...esBase, envId: prod.id, name: 'es-prod' }, ES_PW);
  const esRo = api.saveConnection({ ...esBase, envId: prod.id, name: 'es-ro', readOnly: true }, ES_PW);
  const esBad = api.saveConnection({ ...esBase, envId: test.id, name: 'es-bad' }, 'nope');
  const esJump = api.saveConnection({ ...esBase, envId: test.id, name: 'es-jump', jumpChain: [jump.id] }, ES_PW);
  const zkBase = { id: '', type: 'zk', host: '127.0.0.1', port: ZK_PORT, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, zk: {} };
  const zk = api.saveConnection({ ...zkBase, envId: prod.id, name: 'zk-prod' });
  const zkRo = api.saveConnection({ ...zkBase, envId: prod.id, name: 'zk-ro', readOnly: true });
  const zkJump = api.saveConnection({ ...zkBase, envId: test.id, name: 'zk-jump', jumpChain: [jump.id] });
  const zkBadPort = api.saveConnection({ ...zkBase, envId: test.id, name: 'zk-bad', port: 1 });

  const idx = `it9-alarm-${Date.now()}`;
  let sid;

  // ---------- Elasticsearch ----------
  await t('ES：密码登录，读取版本和集群状态', async () => {
    const r = await api.openSession(es.id);
    sid = r.sid;
    assert.match(r.info, /Elasticsearch 7\.15/);
    const o = await api.esOverview(sid);
    assert.equal(o.cluster, 'park-es');
    assert.ok(['green', 'yellow'].includes(o.status));
  });

  await t('ES：错误密码给出中文原因', async () => {
    const r = await api.testConnection(esBad);
    assert.equal(r.ok, false);
    assert.match(r.error, /用户名密码或 API Key 不正确/);
  });

  await t('ES：建索引需要写权限；写入文档后能查到', async () => {
    let r = await api.esRequest(sid, 'PUT', `/${idx}`, JSON.stringify({ settings: { number_of_shards: 1, number_of_replicas: 1 }, mappings: { properties: { level: { type: 'keyword' }, msg: { type: 'text' }, '@timestamp': { type: 'date' } } } }));
    assert.equal(r.status, 200, r.text);
    const bulk = Array.from({ length: 30 }, (_, i) => `{"index":{}}\n${JSON.stringify({ level: i % 3 ? 'WARN' : 'CRITICAL', msg: '离线超过 300s ' + i, '@timestamp': Date.now() - i * 1000 })}`).join('\n') + '\n';
    r = await api.esRequest(sid, 'POST', `/${idx}/_bulk?refresh=true`, bulk);
    assert.equal(r.status, 200, r.text);
    assert.equal(r.body.errors, false);
    r = await api.esRequest(sid, 'POST', `/${idx}/_search`, JSON.stringify({ size: 5, query: { term: { level: 'CRITICAL' } } }));
    assert.equal(r.body.hits.total.value, 10);
  });

  await t('ES：索引列表、别名、字段补全', async () => {
    await api.esRequest(sid, 'POST', '/_aliases', JSON.stringify({ actions: [{ add: { index: idx, alias: 'park-alarm' } }] }));
    const list = await api.esIndices(sid);
    const it = list.find((x) => x.index === idx);
    assert.ok(it, 'listed');
    assert.equal(it.docs, 30);
    assert.deepEqual(it.aliases, ['park-alarm']);
    assert.equal(it.health, 'yellow', 'single node: replica unassigned');
    const f = (await api.esFields(sid, idx)).map((x) => x.name);
    assert.ok(f.includes('level') && f.includes('@timestamp'));
    const types = await api.esFields(sid, idx);
    assert.equal(types.find((x) => x.name === 'level').type, 'keyword');
  });

  await t('ES：集群变黄时给出未分配原因', async () => {
    const o = await api.esOverview(sid);
    assert.equal(o.status, 'yellow');
    assert.ok(o.unassigned > 0);
    assert.ok(o.unassignedReason && o.unassignedReason.length > 5, o.unassignedReason);
  });

  await t('ES：节点和分片', async () => {
    const n = await api.esNodes(sid);
    assert.equal(n.length, 1);
    assert.equal(n[0].master, true);
    const s = await api.esShards(sid, idx);
    assert.ok(s.find((x) => !x.primary && x.state === 'UNASSIGNED'));
  });

  await t('ES：只读连接可以查（含 POST _search），写入被拦', async () => {
    const r = await api.openSession(esRo.id);
    const q = await api.esRequest(r.sid, 'POST', `/${idx}/_count`, '{}');
    assert.equal(q.body.count, 30);
    await assert.rejects(api.esRequest(r.sid, 'POST', `/${idx}/_doc`, '{"a":1}'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.esRequest(r.sid, 'POST', `/${idx}/_delete_by_query`, '{"query":{"match_all":{}}}', 'es-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    api.closeSession(r.sid);
  });

  await t('ES：_delete_by_query 和删除索引要输入连接名', async () => {
    await assert.rejects(api.esRequest(sid, 'POST', `/${idx}/_delete_by_query?refresh=true`, '{"query":{"term":{"level":"WARN"}}}'), (e) => e instanceof GuardBlocked && !e.readOnly);
    const r = await api.esRequest(sid, 'POST', `/${idx}/_delete_by_query?refresh=true`, '{"query":{"term":{"level":"WARN"}}}', 'es-prod');
    assert.equal(r.body.deleted, 20);
    await assert.rejects(api.esRequest(sid, 'DELETE', `/it9-*`), (e) => e instanceof GuardBlocked);
  });

  await t('ES：经 SSH 跳板查询', async () => {
    const r = await api.openSession(esJump.id);
    assert.deepEqual(r.hops, ['jump']);
    const q = await api.esRequest(r.sid, 'GET', `/${idx}/_count`);
    assert.equal(q.body.count, 10);
    api.closeSession(r.sid);
  });

  await t('ES：删除索引', async () => {
    const r = await api.esRequest(sid, 'DELETE', `/${idx}`, undefined, 'es-prod');
    assert.equal(r.status, 200);
    assert.ok(!(await api.esIndices(sid)).find((x) => x.index === idx));
  });

  // ---------- ZooKeeper ----------
  const base = `/it9-${Date.now()}`;
  let zsid;
  await t('ZK：连接，读集群状态（四字命令）', async () => {
    const r = await api.openSession(zk.id);
    zsid = r.sid;
    assert.match(r.info, /ZooKeeper 3\.8/);
    const s = await api.zkServers(zsid);
    assert.equal(s[0].ok, true);
    assert.equal(s[0].mode, 'standalone');
    const out = await api.zkFourLetter(zsid, `127.0.0.1:${ZK_PORT}`, 'ruok');
    assert.equal(out.trim(), 'imok');
  });

  await t('ZK：建节点、读数据和属性', async () => {
    await api.zkCreate(zsid, base, '', false);
    await api.zkCreate(zsid, `${base}/config`, '', false);
    await api.zkCreate(zsid, `${base}/config/alarm-service`, JSON.stringify({ topic: 'park.alarm', concurrency: 4 }), false);
    const d = await api.zkGet(zsid, `${base}/config/alarm-service`);
    assert.equal(JSON.parse(d.text).concurrency, 4);
    assert.equal(d.stat.version, 0);
    assert.equal(d.binary, false);
    assert.ok(d.acl.find((a) => a.scheme === 'world' && a.perms === 'rwcda'));
    const kids = await api.zkChildren(zsid, base);
    assert.deepEqual(kids.map((k) => k.name), ['config']);
    assert.equal(kids[0].numChildren, 1);
  });

  await t('ZK：生产节点修改要输入连接名；带版本号保存', async () => {
    const p = `${base}/config/alarm-service`;
    await assert.rejects(api.zkSet(zsid, p, '{"concurrency":6}', 0), (e) => e instanceof GuardBlocked);
    const st = await api.zkSet(zsid, p, '{"concurrency":6}', 0, 'zk-prod');
    assert.equal(st.version, 1);
  });

  await t('ZK：别人先改过，旧版本号保存被拒绝', async () => {
    const p = `${base}/config/alarm-service`;
    await assert.rejects(api.zkSet(zsid, p, '{"x":1}', 0, 'zk-prod'), /版本冲突/);
    assert.equal(JSON.parse((await api.zkGet(zsid, p)).text).concurrency, 6);
  });

  await t('ZK：临时节点被标出', async () => {
    await api.zkCreate(zsid, `${base}/providers`, '', false);
    await api.zkCreate(zsid, `${base}/providers/${encodeURIComponent('dubbo://10.20.2.11:20880/com.park.AlarmService')}`, '', true);
    const kids = await api.zkChildren(zsid, `${base}/providers`);
    assert.equal(kids[0].ephemeral, true);
  });

  await t('ZK：路径搜索（支持 * 和 URL 编码的 Dubbo 地址）', async () => {
    const r = await api.zkSearch(zsid, `${base}/*/alarm*`);
    assert.deepEqual(r.paths, [`${base}/config/alarm-service`]);
    const r2 = await api.zkSearch(zsid, `${base}/providers/*10.20.2.11*`);
    assert.equal(r2.paths.length, 1);
  });

  await t('ZK：只读连接不能改、不能删', async () => {
    const r = await api.openSession(zkRo.id);
    await assert.rejects(api.zkSet(r.sid, `${base}/config/alarm-service`, 'x', 1, 'zk-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.zkCreate(r.sid, `${base}/x`, '', false), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.zkDelete(r.sid, base, -1, true, 'zk-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    assert.ok((await api.zkChildren(r.sid, base)).length > 0, 'reads ok');
    api.closeSession(r.sid);
  });

  await t('ZK：经 SSH 跳板读取，四字命令也走隧道', async () => {
    const r = await api.openSession(zkJump.id);
    assert.deepEqual(r.hops, ['jump']);
    const d = await api.zkGet(r.sid, `${base}/config/alarm-service`);
    assert.equal(JSON.parse(d.text).concurrency, 6);
    const s = await api.zkServers(r.sid);
    assert.equal(s[0].ok, true);
    api.closeSession(r.sid);
  });

  await t('ZK：有子节点时普通删除失败；递归删除需确认', async () => {
    const c = await api.zkCount(zsid, base);
    assert.equal(c.count, 4);
    await assert.rejects(api.zkDelete(zsid, base, -1, false, 'zk-prod'), /还有子节点/);
    await assert.rejects(api.zkDelete(zsid, base, -1, true), (e) => e instanceof GuardBlocked);
    await assert.rejects(api.zkDelete(zsid, '/zookeeper', -1, true, 'zk-prod'), /系统节点/);
    await api.zkDelete(zsid, base, -1, true, 'zk-prod');
    assert.ok(!(await api.zkChildren(zsid, '/')).find((k) => base.endsWith(k.name)));
  });

  await t('ZK：连接失败给出中文原因', async () => {
    const r = await api.testConnection(zkBadPort);
    assert.equal(r.ok, false);
    assert.match(r.error, /ZK：/);
  });

  api.closeAll();
  console.log('\n=== ShellDeck ES / ZK 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
