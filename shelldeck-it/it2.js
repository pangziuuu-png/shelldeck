// Integration tests for v0.2 backend: port forwarding through the SSH jump host,
// and the one-time group confirmation token used by multi-session sync.
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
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
const get = (port) => new Promise((resolve, reject) => {
  http.get({ host: '127.0.0.1', port, path: '/', timeout: 5000 }, (res) => {
    let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b }));
  }).on('error', reject).on('timeout', () => reject(new Error('timeout')));
});

(async () => {
  // A fake internal web console only reachable "behind" the jump host (we bind it on loopback;
  // the forward still has to traverse the SSH direct-tcpip channel to reach it).
  const web = http.createServer((req, res) => { res.writeHead(200, { 'content-type': 'text/plain' }); res.end('NACOS-CONSOLE-OK'); });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const webPort = web.address().port;

  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it2-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT2' });
  const env = store.data.envs.find((e) => e.kind === 'prod');
  const jump = api.saveConnection({ id: '', envId: env.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });

  let fwId;
  await t('端口转发 · 经跳板访问内网网页', async () => {
    const localPort = await api.fwSuggestPort(18848);
    const rule = api.fwSave({ id: '', name: 'Nacos', via: [jump.id], targetHost: '127.0.0.1', targetPort: webPort, localPort, autoStart: false, openBrowser: false });
    fwId = rule.id;
    const st = await api.fwStart(rule.id);
    assert.ok(st.running, 'should be running');
    const r = await get(localPort);
    assert.equal(r.status, 200);
    assert.equal(r.body, 'NACOS-CONSOLE-OK');
    const after = api.fwList().status.find((s) => s.id === rule.id);
    assert.ok(after.bytesIn > 0, 'should count bytes');
  });

  await t('端口转发 · 只监听 127.0.0.1', async () => {
    const r = api.fwList().rules.find((x) => x.id === fwId);
    // Binding the same port on 0.0.0.0 must still be possible only if we did NOT bind all interfaces.
    // Simplest robust check: connecting via a non-loopback address of this host must fail.
    const ifaces = Object.values(os.networkInterfaces()).flat().filter((i) => i && i.family === 'IPv4' && !i.internal);
    if (!ifaces.length) return; // no LAN interface on this box; nothing to check
    await assert.rejects(() => new Promise((resolve, reject) => {
      const s = net.connect({ host: ifaces[0].address, port: r.localPort, timeout: 1500 }, () => { s.destroy(); resolve(); });
      s.on('error', reject); s.on('timeout', () => { s.destroy(); reject(new Error('timeout')); });
    }));
  });

  await t('端口转发 · 停止后端口释放', async () => {
    const r = api.fwList().rules.find((x) => x.id === fwId);
    api.fwStop(fwId);
    assert.equal(await api.fwPortFree(r.localPort), true);
  });

  await t('端口转发 · 本机端口冲突给出明确提示', async () => {
    const blocker = net.createServer();
    await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
    const busy = blocker.address().port;
    const rule = api.fwSave({ id: '', name: 'X', via: [jump.id], targetHost: '127.0.0.1', targetPort: webPort, localPort: busy, autoStart: false, openBrowser: false });
    await assert.rejects(() => api.fwStart(rule.id), /占用/);
    blocker.close();
    api.fwRemove(rule.id);
  });

  await t('端口转发 · 跳板访问不到目标时报错', async () => {
    const localPort = await api.fwSuggestPort(19999);
    const rule = api.fwSave({ id: '', name: 'Bad', via: [jump.id], targetHost: '127.0.0.1', targetPort: 1, localPort, autoStart: false, openBrowser: false });
    await assert.rejects(() => api.fwStart(rule.id), /无法访问/);
    assert.equal(await api.fwPortFree(localPort), true, 'failed start must not leak the listener');
    api.fwRemove(rule.id);
  });

  await t('端口转发 · 自动启动', async () => {
    const r = api.fwList().rules.find((x) => x.id === fwId);
    api.fwSave({ ...r, autoStart: true });
    store.lock();
    api.unlock('test-master');
    await new Promise((res) => setTimeout(res, 1500));
    assert.ok(api.fwList().status.find((s) => s.id === fwId).running, 'should auto-start on unlock');
    api.fwStop(fwId);
  });

  // ---- sync group token ----
  await t('同步确认 · 一次确认对整组生效', async () => {
    const a = (await api.openSession(jump.id, 80, 24)).sid;
    const b = (await api.openSession(jump.id, 80, 24)).sid;
    const line = 'rm -rf /tmp/build';
    assert.equal(api.shellCheck(a, line).ok, false, 'blocked without confirmation');
    const tok = api.syncConfirm([a, b], line, '确认');
    assert.equal(api.shellCheck(a, line, tok).ok, true);
    assert.equal(api.shellCheck(b, line, tok).ok, true);
    // Single use: each session consumed its slot.
    assert.equal(api.shellCheck(a, line, tok).ok, false, 'token must not be reusable');
    api.closeSession(a); api.closeSession(b);
  });

  await t('同步确认 · token 不能用于别的命令或别的会话', async () => {
    const a = (await api.openSession(jump.id, 80, 24)).sid;
    const c = (await api.openSession(jump.id, 80, 24)).sid;
    const tok = api.syncConfirm([a], 'rm -rf /tmp/x', '确认');
    assert.equal(api.shellCheck(a, 'rm -rf /', tok).ok, false, 'different line');
    assert.equal(api.shellCheck(c, 'rm -rf /tmp/x', tok).ok, false, 'session not in group');
    assert.throws(() => api.syncConfirm([a], 'x', 'ok'), /确认/);
    api.closeSession(a); api.closeSession(c);
  });

  api.closeAll();
  web.close();
  console.log('\n=== ShellDeck v0.2 集成测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
