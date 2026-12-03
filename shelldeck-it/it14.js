// Integration test: SSH host key pinning (trust on first use) against the test SSH server
// (servers.js on 127.0.0.1:2222). Direct and as a jump host.
const fs = require('fs'), os = require('os'), path = require('path'), assert = require('assert');
const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));
const PORT = Number(process.env.SSH_PORT || 2222);

(async () => {
  const results = [];
  let ok = 0, fail = 0;
  const t = async (name, fn) => { try { await fn(); results.push('PASS ' + name); ok++; } catch (e) { results.push('FAIL ' + name + '  ' + e.message); fail++; } };
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it14-')));
  s.unlock('demo-master');
  const api = new Api(s, () => undefined);
  api.saveProject({ name: 'hk', code: 'HK01' });
  const env = s.data.envs[0];
  const base = { id: '', envId: env.id, type: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
  const c = api.saveConnection({ ...base, name: 'app-01' }, 'test');

  await t('first connect records the host key', async () => {
    assert.equal(api.sshHostKey('127.0.0.1', PORT), null);
    const r = await api.openSession(c.id);
    api.closeSession(r.sid);
    const k = api.sshHostKey('127.0.0.1', PORT);
    assert.ok(k && /^SHA256:[A-Za-z0-9+/]{43}$/.test(k.fp), JSON.stringify(k));
  });
  await t('same key reconnects', async () => {
    const r = await api.openSession(c.id);
    api.closeSession(r.sid);
  });
  await t('a different recorded key refuses the connection, password never sent', async () => {
    const real = s.data.knownHosts[`127.0.0.1:${PORT}`].fp;
    s.data.knownHosts[`127.0.0.1:${PORT}`].fp = 'A'.repeat(43);
    await assert.rejects(api.openSession(c.id), (e) => /主机密钥和上次不一样/.test(e.message) && e.message.includes(real));
    assert.equal(s.data.knownHosts[`127.0.0.1:${PORT}`].fp, 'A'.repeat(43), 'rejected key must not overwrite the record');
  });
  await t('testConnection shows the same refusal', async () => {
    const r = await api.testConnection({ ...c }, 'test');
    assert.equal(r.ok, false);
    assert.match(r.error, /主机密钥和上次不一样/);
  });
  await t('a database behind a pinned-but-changed jump host is refused too', async () => {
    const j = api.saveConnection({ ...base, name: 'via-jump', type: 'redis', host: '10.9.9.9', port: 6379, jumpChain: [c.id] }, '');
    await assert.rejects(api.openSession(j.id), (e) => /主机密钥和上次不一样/.test(e.message));
  });
  await t('reset the fingerprint, next connect records the real key again', async () => {
    assert.equal(api.sshForgetHostKey('127.0.0.1', PORT), true);
    const r = await api.openSession(c.id);
    api.closeSession(r.sid);
    assert.ok(api.sshHostKey('127.0.0.1', PORT));
  });

  console.log('\n=== ShellDeck SSH 主机指纹测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  api.closeAll?.();
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
