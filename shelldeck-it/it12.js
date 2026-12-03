// Integration test: Redis structured create / edit on the local test Redis.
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
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it12-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  api.saveProject({ name: 'IT12' });
  const test = store.data.envs.find((e) => e.kind === 'test');
  const base = { id: '', envId: test.id, type: 'redis', host: '127.0.0.1', port: ports.redis, jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, redis: { mode: 'standalone', db: 0 } };
  const rw = api.saveConnection({ ...base, name: 'rds', readOnly: false }, 'redispw');
  const ro = api.saveConnection({ ...base, name: 'rds-ro', readOnly: true }, 'redispw');
  const sid = (await api.openSession(rw.id)).sid;
  const P = `it12:${Date.now()}:`;

  await t('新建 6 种类型，带 TTL', async () => {
    await api.redisCreate(sid, P + 's', 'string', [['hello 中文']], 3600, 'new');
    await api.redisCreate(sid, P + 'h', 'hash', [['online', '1'], ['ip', '10.20.5.17']], undefined, 'new');
    await api.redisCreate(sid, P + 'l', 'list', [['a'], ['b'], ['a']], undefined, 'new');
    await api.redisCreate(sid, P + 'set', 'set', [['x'], ['y']], undefined, 'new');
    await api.redisCreate(sid, P + 'z', 'zset', [['m1', '1.5'], ['m2', '3']], undefined, 'new');
    await api.redisCreate(sid, P + 'x', 'stream', [['event', 'online'], ['ip', '1.2.3.4']], undefined, 'new');
    const s = await api.redisGet(sid, P + 's');
    assert.equal(s.value, 'hello 中文');
    assert.ok(s.ttl > 3500);
    assert.deepEqual((await api.redisGet(sid, P + 'h')).value.sort(), [['ip', '10.20.5.17'], ['online', '1']]);
    assert.deepEqual((await api.redisGet(sid, P + 'l')).value, ['a', 'b', 'a']);
    assert.deepEqual((await api.redisGet(sid, P + 'z')).value, [['m1', '1.5'], ['m2', '3']]);
    assert.equal((await api.redisGet(sid, P + 'x')).size, 1);
  });

  await t('key 已存在：不写入，返回已存在；合并；覆盖要确认', async () => {
    const r = await api.redisCreate(sid, P + 'h', 'hash', [['new', 'v']], undefined, 'new');
    assert.deepEqual(r, { exists: true, type: 'hash' });
    assert.equal((await api.redisGet(sid, P + 'h')).size, 2, 'unchanged');
    await api.redisCreate(sid, P + 'h', 'hash', [['new', 'v']], undefined, 'merge');
    assert.equal((await api.redisGet(sid, P + 'h')).size, 3);
    await assert.rejects(api.redisCreate(sid, P + 'h', 'string', [['x']], undefined, 'merge'), /不能按 string 合并/);
    await assert.rejects(api.redisCreate(sid, P + 'h', 'string', [['x']], undefined, 'replace'), (e) => e instanceof GuardBlocked);
    await api.redisCreate(sid, P + 'h', 'string', [['x']], undefined, 'replace', 'rds');
    assert.equal((await api.redisGet(sid, P + 'h')).type, 'string');
  });

  await t('ZSet 分数不是数字时拒绝，且不留下半成品', async () => {
    await assert.rejects(api.redisCreate(sid, P + 'zbad', 'zset', [['a', '1'], ['b', 'abc']], undefined, 'new'), /不是数字/);
    await assert.rejects(api.redisGet(sid, P + 'zbad'), /不存在/);
  });

  await t('Hash：改值、改字段名、删字段', async () => {
    await api.redisCreate(sid, P + 'h2', 'hash', [['a', '1'], ['b', '2']], undefined, 'new');
    await api.redisEdit(sid, P + 'h2', 'hset', 'a', '100');
    await api.redisEdit(sid, P + 'h2', 'hrename', 'b', '2', 'bb');
    await api.redisEdit(sid, P + 'h2', 'hdel', 'a');
    assert.deepEqual((await api.redisGet(sid, P + 'h2')).value, [['bb', '2']]);
  });

  await t('List：按下标改、按下标删（有重复值也只删那一个）、头尾添加', async () => {
    await api.redisEdit(sid, P + 'l', 'lset', '1', 'B');
    await api.redisEdit(sid, P + 'l', 'lremAt', '2');
    await api.redisEdit(sid, P + 'l', 'lpush', 'first');
    await api.redisEdit(sid, P + 'l', 'rpush', 'last');
    assert.deepEqual((await api.redisGet(sid, P + 'l')).value, ['first', 'a', 'B', 'last']);
  });

  await t('Set / ZSet / String / Stream 编辑', async () => {
    await api.redisEdit(sid, P + 'set', 'sreplace', 'x', 'xx');
    assert.deepEqual((await api.redisGet(sid, P + 'set')).value.sort(), ['xx', 'y']);
    await api.redisEdit(sid, P + 'z', 'zreplace', 'm1', 'M1', '9');
    await assert.rejects(api.redisEdit(sid, P + 'z', 'zadd', 'q', 'NaNx'), /分数/);
    assert.deepEqual((await api.redisGet(sid, P + 'z')).value, [['m2', '3'], ['M1', '9']]);
    await api.redisEdit(sid, P + 's', 'set', 'changed');
    const s = await api.redisGet(sid, P + 's');
    assert.equal(s.value, 'changed');
    assert.ok(s.ttl > 3500, 'KEEPTTL');
    await api.redisEdit(sid, P + 'x', 'xadd', JSON.stringify(['event', 'offline']));
    assert.equal((await api.redisGet(sid, P + 'x')).size, 2);
  });

  await t('TTL 和重命名（目标存在时不覆盖）', async () => {
    await api.redisEdit(sid, P + 's', 'expire', '0');
    assert.equal((await api.redisGet(sid, P + 's')).ttl, -1);
    await assert.rejects(api.redisEdit(sid, P + 's', 'rename', P + 'set'), /已存在/);
    await api.redisEdit(sid, P + 's', 'rename', P + 's2');
    assert.equal((await api.redisGet(sid, P + 's2')).value, 'changed');
  });

  await t('只读连接：新建、编辑都被拦截', async () => {
    const r = (await api.openSession(ro.id)).sid;
    await assert.rejects(api.redisCreate(r, P + 'no', 'string', [['x']], undefined, 'new'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.redisEdit(r, P + 'h2', 'hset', 'a', '1'), (e) => e instanceof GuardBlocked && e.readOnly);
    api.closeSession(r);
  });

  for (const k of ['s2', 'h', 'h2', 'l', 'set', 'z', 'x']) await api.redisExec(sid, `DEL ${P}${k}`).catch(() => undefined);
  api.closeAll();
  console.log('\n=== ShellDeck Redis 新建 / 编辑 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
