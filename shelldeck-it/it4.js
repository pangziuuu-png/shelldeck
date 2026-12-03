// Integration tests: unexpected-disconnect signalling (drives auto-reconnect) and
// session logs that survive a reconnect.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return; await sleep(50); } throw new Error(`timeout: ${what}`); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'it4-'));
  const store = new Store(path.join(tmp, 'data'));
  store.unlock('test-master');
  const closed = [];
  const text = {};
  const api = new Api(store, (ch, sid, a) => {
    if (ch === 'session:closed') closed.push({ sid, info: a });
    if (ch === 'shell:data') text[sid] = (text[sid] || '') + a;
  });
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT4' });
  const env = store.data.envs.find((e) => e.kind === 'dev');
  const conn = api.saveConnection({ id: '', envId: env.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 });

  await t('网络断开 → 通知界面“意外断开”（触发自动重连）', async () => {
    closed.length = 0;
    const { sid } = await api.openSession(conn.id, 80, 24);
    await sleep(300);
    api.shellWrite(sid, '__drop\r');
    await waitFor(() => closed.some((c) => c.sid === sid), 8000, 'close event');
    const ev = closed.find((c) => c.sid === sid);
    assert.equal(ev.info && ev.info.unexpected, true);
    assert.equal(closed.filter((c) => c.sid === sid).length, 1, 'reported exactly once');
  });

  await t('用户主动关闭 → 不通知“意外断开”（不会自动重连）', async () => {
    closed.length = 0;
    const { sid } = await api.openSession(conn.id, 80, 24);
    await sleep(300);
    api.closeSession(sid);
    await sleep(800);
    assert.equal(closed.filter((c) => c.sid === sid && c.info && c.info.unexpected).length, 0);
  });

  await t('会话日志：记录输出、去掉颜色/控制码', async () => {
    const { sid } = await api.openSession(conn.id, 80, 24);
    const file = api.logStart(sid, path.join(tmp, 'logs'));
    await sleep(200);
    api.shellWrite(sid, 'echo 部署完成\r');
    await waitFor(() => (text[sid] || '').includes('部署完成'), 5000, 'echo');
    const out = api.logStop(sid);
    assert.equal(out, file);
    const body = fs.readFileSync(file, 'utf8');
    assert.ok(body.includes('ran: echo 部署完成'), body.slice(-200));
    assert.ok(!body.includes('\x1b'), 'no escape codes in log');
    assert.ok(body.includes('app-01') && body.includes('会话结束'));
    api.closeSession(sid);
  });

  await t('会话日志：断线重连后继续写入同一个文件', async () => {
    const { sid: s1 } = await api.openSession(conn.id, 80, 24);
    const file = api.logStart(s1, path.join(tmp, 'logs'));
    await sleep(200);
    api.shellWrite(s1, 'echo before-drop\r');
    await waitFor(() => (text[s1] || '').includes('before-drop'), 5000, 'before');
    api.shellWrite(s1, '__drop\r');
    await waitFor(() => closed.some((c) => c.sid === s1), 8000, 'drop');
    // Renderer reconnects and moves the log to the new session.
    const { sid: s2 } = await api.openSession(conn.id, 80, 24);
    api.logMove(s1, s2);
    assert.equal(api.logStatus(s2), file);
    await sleep(200);
    api.shellWrite(s2, 'echo after-reconnect\r');
    await waitFor(() => (text[s2] || '').includes('after-reconnect'), 5000, 'after');
    api.logStop(s2);
    const body = fs.readFileSync(file, 'utf8');
    assert.ok(body.indexOf('before-drop') < body.indexOf('连接已断开'), 'drop marked after earlier output');
    assert.ok(body.indexOf('已重新连接') < body.indexOf('after-reconnect'), 'reconnect marked before new output');
    api.closeSession(s2);
  });

  api.closeAll();
  console.log('\n=== ShellDeck 重连 / 日志测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
