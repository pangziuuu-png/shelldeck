// Integration test: Kafka against a real broker (KRaft, 127.0.0.1:19092), direct and through the SSH jump host.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api, GuardBlocked } = require(path.join(SD, 'api'));
const { Kafka, logLevel } = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'kafkajs'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
const KPORT = Number(process.env.KAFKA_PORT || 19092);

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack || e.message}`); }
}

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it7-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT7' });
  const env = store.data.envs.find((e) => e.kind === 'prod');
  const base = { id: '', envId: env.id, type: 'kafka', host: '127.0.0.1', port: KPORT, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, kafka: { sasl: 'none' } };
  const direct = api.saveConnection({ ...base, name: 'kafka-local' });
  const jump = api.saveConnection({ id: '', envId: env.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
  const viaJump = api.saveConnection({ ...base, name: 'kafka-via-jump', jumpChain: [jump.id] });
  const ro = api.saveConnection({ ...base, name: 'kafka-ro', readOnly: true });

  const topic = `it7-${Date.now()}`;
  const group = `it7-group-${Date.now()}`;

  // Seed: a topic with 3 partitions, 30 messages with keys, and a group that consumed 10 of them.
  const k = new Kafka({ clientId: 'it7', brokers: [`127.0.0.1:${KPORT}`], logLevel: logLevel.NOTHING });
  const adm = k.admin(); await adm.connect();
  await adm.createTopics({ topics: [{ topic, numPartitions: 3, replicationFactor: 1 }], waitForLeaders: true });
  const prod = k.producer(); await prod.connect();
  const sent = [];
  for (let i = 0; i < 30; i++) sent.push({ key: `dev-${i % 5}`, value: JSON.stringify({ i, msg: '告警 ' + i }), partition: i % 3, headers: { src: 'it7' } });
  await prod.send({ topic, messages: sent });
  await prod.disconnect();
  await adm.setOffsets({ groupId: group, topic, partitions: [{ partition: 0, offset: '4' }, { partition: 1, offset: '3' }, { partition: 2, offset: '3' }] });
  await adm.disconnect();

  let sid;
  await t('直连：打开会话，列 Broker', async () => {
    const r = await api.openSession(direct.id);
    sid = r.sid;
    assert.match(r.info, /Kafka · 1 Broker/);
    const b = await api.kfBrokers(sid);
    assert.equal(b.brokers.length, 1);
    assert.equal(b.brokers[0].controller, true);
  });

  await t('Topic 列表和分区详情', async () => {
    const ts = await api.kfTopics(sid);
    const it = ts.find((x) => x.name === topic);
    assert.ok(it, 'topic listed');
    assert.equal(it.partitions, 3);
    const d = await api.kfTopic(sid, topic);
    assert.deepEqual(d.partitions.map((p) => p.high), ['10', '10', '10']);
  });

  await t('消费组积压：按分区算 Lag', async () => {
    const gs = await api.kfGroups(sid);
    assert.ok(gs.find((g) => g.groupId === group), 'group listed');
    const g = await api.kfGroup(sid, group);
    assert.equal(g.totalLag, 30 - 10);
    assert.deepEqual(g.rows.map((r) => r.lag), [6, 7, 7]);
  });

  await t('消息浏览：最新 5 条，含 key / value / header', async () => {
    const r = await api.kfBrowse(sid, topic, 0, { limit: 5 });
    assert.equal(r.messages.length, 5);
    assert.deepEqual(r.messages.map((m) => m.offset), ['5', '6', '7', '8', '9']);
    const m = r.messages[4];
    assert.equal(JSON.parse(m.value).i, 27);
    assert.equal(m.key, 'dev-2');
    assert.equal(m.headers.src, 'it7');
  });

  await t('消息浏览：从指定 Offset 开始', async () => {
    const r = await api.kfBrowse(sid, topic, 1, { from: '2', limit: 3 });
    assert.deepEqual(r.messages.map((m) => m.offset), ['2', '3', '4']);
  });

  await t('重置 Offset：预览不改数据，执行需输入连接名', async () => {
    const plan = await api.kfResetPlan(sid, group, topic, { kind: 'earliest' });
    assert.deepEqual(plan.map((p) => p.to), ['0', '0', '0']);
    assert.equal((await api.kfGroup(sid, group)).totalLag, 20, 'preview changed nothing');
    await assert.rejects(api.kfResetApply(sid, group, topic, { kind: 'earliest' }), (e) => e instanceof GuardBlocked);
    await api.kfResetApply(sid, group, topic, { kind: 'earliest' }, 'kafka-local');
    assert.equal((await api.kfGroup(sid, group)).totalLag, 30);
  });

  await t('重置 Offset：按时间', async () => {
    await api.kfResetApply(sid, group, topic, { kind: 'datetime', ts: Date.now() + 3600e3 }, 'kafka-local');
    assert.equal((await api.kfGroup(sid, group)).totalLag, 0, 'future time → end');
  });

  await t('发送消息，然后能读到', async () => {
    const r = await api.kfProduce(sid, topic, { key: 'k1', value: 'hello-shelldeck', partition: 2 });
    assert.equal(r.partition, 2);
    const b = await api.kfBrowse(sid, topic, 2, { limit: 1 });
    assert.equal(b.messages[0].value, 'hello-shelldeck');
  });

  await t('扩分区需确认；删除 Topic 需确认', async () => {
    await assert.rejects(api.kfAddPartitions(sid, topic, 4), (e) => e instanceof GuardBlocked);
    await api.kfAddPartitions(sid, topic, 4, 'kafka-local');
    assert.equal((await api.kfTopic(sid, topic)).partitions.length, 4);
  });

  await t('只读连接：发送、建 Topic、重置都被拦截', async () => {
    const r = await api.openSession(ro.id);
    await assert.rejects(api.kfProduce(r.sid, topic, { value: 'x' }), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.kfCreateTopic(r.sid, 'nope', 1, 1), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.kfResetApply(r.sid, group, topic, { kind: 'earliest' }, 'kafka-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    assert.ok((await api.kfTopics(r.sid)).length > 0, 'reads still work');
    api.closeSession(r.sid);
  });

  await t('经 SSH 跳板：Broker 地址自动走隧道，可读消息', async () => {
    const r = await api.openSession(viaJump.id);
    assert.deepEqual(r.hops, ['jump']);
    const b = await api.kfBrowse(r.sid, topic, 0, { limit: 2 });
    assert.equal(b.messages.length, 2);
    const g = await api.kfGroup(r.sid, group);
    assert.ok(g.rows.length >= 3);
    api.closeSession(r.sid);
  });

  await t('删除 Topic', async () => {
    await assert.rejects(api.kfDeleteTopic(sid, topic, 'wrong'), (e) => e instanceof GuardBlocked);
    // Kafka on Windows can't rename an open log dir and takes the broker down on delete.
    // Production brokers run on Linux; on this test box only the guard is checked.
    if (process.platform === 'win32' && !process.env.KAFKA_REAL_DELETE) return;
    await api.kfDeleteTopic(sid, topic, 'kafka-local');
    await new Promise((r) => setTimeout(r, 1500));
    assert.ok(!(await api.kfTopics(sid)).find((x) => x.name === topic));
  });

  await t('连接失败给出中文原因', async () => {
    const bad = api.saveConnection({ ...base, name: 'kafka-bad', port: 1 });
    const r = await api.testConnection(bad);
    assert.equal(r.ok, false);
    assert.match(r.error, /Kafka：/);
  });

  api.closeAll();
  console.log('\n=== ShellDeck Kafka 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
