// Integration test: Kafka topic configs, purge, consumer group create / delete on the local broker.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api, GuardBlocked } = require(path.join(SD, 'api'));
const KPORT = 19092;

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack || e.message}`); }
}
const cfgOf = async (api, sid, topic) => Object.fromEntries((await api.kfTopicConfig(sid, topic)).map((c) => [c.name, c.value]));

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it13-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  api.saveProject({ name: 'IT13' });
  const test = store.data.envs.find((e) => e.kind === 'test');
  const base = { id: '', envId: test.id, type: 'kafka', host: '127.0.0.1', port: KPORT, jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, kafka: { sasl: 'none' } };
  const c = api.saveConnection({ ...base, name: 'kf', readOnly: false });
  const ro = api.saveConnection({ ...base, name: 'kf-ro', readOnly: true });
  const sid = (await api.openSession(c.id)).sid;
  const T = `it13-${Date.now()}`;

  await t('新建 Topic 时带配置（保留时间、max.message.bytes）', async () => {
    await api.kfCreateTopic(sid, T, 3, 1, { 'retention.ms': '604800000', 'max.message.bytes': '2097152' });
    const cfg = await cfgOf(api, sid, T);
    assert.equal(cfg['retention.ms'], '604800000');
    assert.equal(cfg['max.message.bytes'], '2097152');
  });

  await t('配置项名称不合法时拒绝', async () => {
    await assert.rejects(api.kfCreateTopic(sid, T + 'x', 1, 1, { 'bad name; x': '1' }), /不合法/);
  });

  await t('修改配置：改保留时间要确认；其他已有配置保持不变；可以删配置项', async () => {
    await assert.rejects(api.kfAlterTopicConfig(sid, T, { 'retention.ms': '86400000' }, []), (e) => e instanceof GuardBlocked);
    await api.kfAlterTopicConfig(sid, T, { 'retention.ms': '86400000' }, [], 'kf');
    let cfg = await cfgOf(api, sid, T);
    assert.equal(cfg['retention.ms'], '86400000');
    assert.equal(cfg['max.message.bytes'], '2097152', 'other override kept');
    await api.kfAlterTopicConfig(sid, T, { 'min.insync.replicas': '1' }, ['max.message.bytes']);
    cfg = await cfgOf(api, sid, T);
    assert.notEqual(cfg['max.message.bytes'], '2097152', 'reset to default');
    assert.equal(cfg['retention.ms'], '86400000');
  });

  await t('清空消息：要确认，清空后分区里没有可读消息', async () => {
    for (let i = 0; i < 9; i++) await api.kfProduce(sid, T, { value: `m${i}`, partition: i % 3 });
    await assert.rejects(api.kfPurgeTopic(sid, T), (e) => e instanceof GuardBlocked);
    const n = await api.kfPurgeTopic(sid, T, 'kf');
    assert.equal(n, 9);
    for (const p of [0, 1, 2]) assert.equal((await api.kfBrowse(sid, T, p, { limit: 10 })).messages.length, 0);
  });

  const G = `it13-group-${Date.now()}`;
  await t('新建消费组（从最新 / 最早），已存在时拒绝', async () => {
    for (let i = 0; i < 6; i++) await api.kfProduce(sid, T, { value: `n${i}`, partition: i % 3 });
    await api.kfCreateGroup(sid, G, T, 'latest');
    assert.equal((await api.kfGroup(sid, G)).totalLag, 0);
    await api.kfCreateGroup(sid, G + '-e', T, 'earliest');
    assert.equal((await api.kfGroup(sid, G + '-e')).totalLag, 6);
    await assert.rejects(api.kfCreateGroup(sid, G, T, 'latest'), /已存在/);
    await assert.rejects(api.kfCreateGroup(sid, 'bad group!', T, 'latest'), /只能包含/);
  });

  await t('删除消费组要确认', async () => {
    await assert.rejects(api.kfDeleteGroup(sid, G), (e) => e instanceof GuardBlocked);
    await api.kfDeleteGroup(sid, G, 'kf');
    await api.kfDeleteGroup(sid, G + '-e', 'kf');
    const gs = await api.kfGroups(sid);
    assert.ok(!gs.find((g) => g.groupId === G));
  });

  await t('只读连接：改配置、清空、新建 / 删除消费组都被拦截', async () => {
    const r = (await api.openSession(ro.id)).sid;
    await assert.rejects(api.kfAlterTopicConfig(r, T, { 'retention.ms': '1' }, [], 'kf-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.kfPurgeTopic(r, T, 'kf-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.kfCreateGroup(r, 'x', T, 'latest'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.kfDeleteGroup(r, 'x', 'kf-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    api.closeSession(r);
  });

  // Topic deletion crashes the Windows test broker (see it7); leave the topic.
  api.closeAll();
  console.log('\n=== ShellDeck Kafka 新增 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
