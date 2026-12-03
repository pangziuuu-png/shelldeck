// Integration tests: folder upload/download over SFTP, and rz/sz (ZMODEM) through
// the real ShellSession byte path, using zmodem peers on the test SSH server.
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
const ROOT = path.join(__dirname, 'sftp-root');

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack ? e.stack.split('\n').slice(0, 2).join(' | ') : e}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return; await sleep(50); } throw new Error(`timeout waiting for ${what}`); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'it3-'));
  const store = new Store(path.join(tmp, 'data'));
  store.unlock('test-master');
  const events = [];
  const api = new Api(store, (ch, sid, ev) => { if (ch === 'zm:event') events.push(ev); });
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT3' });
  const env = store.data.envs.find((e) => e.kind === 'dev');
  const conn = api.saveConnection({ id: '', envId: env.id, name: 'box', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 });

  // ---- folder transfer ----
  const localTree = path.join(tmp, 'deploy');
  fs.mkdirSync(path.join(localTree, 'conf', 'nested'), { recursive: true });
  fs.writeFileSync(path.join(localTree, 'app.jar'), Buffer.alloc(200 * 1024, 7));
  fs.writeFileSync(path.join(localTree, 'conf', 'app.yml'), 'server:\n  port: 8080\n');
  fs.writeFileSync(path.join(localTree, 'conf', 'nested', '中文.txt'), '内容');

  await t('文件夹上传 · 递归、保留目录结构、中文文件名', async () => {
    const { sid } = await api.openSession(conn.id, 80, 24);
    try {
      fs.rmSync(path.join(ROOT, 'deploy'), { recursive: true, force: true });
      await api.sftpUploadTree(sid, localTree, '/', 'j1');
      assert.equal(fs.statSync(path.join(ROOT, 'deploy', 'app.jar')).size, 200 * 1024);
      assert.equal(fs.readFileSync(path.join(ROOT, 'deploy', 'conf', 'app.yml'), 'utf8'), 'server:\n  port: 8080\n');
      assert.equal(fs.readFileSync(path.join(ROOT, 'deploy', 'conf', 'nested', '中文.txt'), 'utf8'), '内容');
    } finally { api.closeSession(sid); }
  });

  await t('文件夹下载 · 递归还原', async () => {
    const { sid } = await api.openSession(conn.id, 80, 24);
    try {
      const out = path.join(tmp, 'dl');
      fs.mkdirSync(out);
      const got = await api.sftpDownloadTree(sid, '/deploy', out, 'j2');
      assert.equal(got, path.join(out, 'deploy'));
      assert.equal(fs.statSync(path.join(out, 'deploy', 'app.jar')).size, 200 * 1024);
      assert.equal(fs.readFileSync(path.join(out, 'deploy', 'conf', 'nested', '中文.txt'), 'utf8'), '内容');
    } finally { api.closeSession(sid); }
  });

  await t('只读连接禁止上传', async () => {
    const ro = api.saveConnection({ ...conn, id: '', name: 'box-ro', readOnly: true });
    const { sid } = await api.openSession(ro.id, 80, 24);
    try { await assert.rejects(() => api.sftpUploadTree(sid, localTree, '/', 'j3'), /只读/); }
    finally { api.closeSession(sid); api.deleteConnection(ro.id); }
  });

  // ---- rz / sz ----
  const upFile = path.join(tmp, 'upload-me.bin');
  const upBytes = Buffer.alloc(300 * 1024);
  for (let i = 0; i < upBytes.length; i++) upBytes[i] = (i * 31 + 7) & 0xff; // binary, includes ZDLE-escaped bytes
  fs.writeFileSync(upFile, upBytes);

  await t('rz · 终端输入 rz 上传二进制文件，内容逐字节一致', async () => {
    fs.rmSync(path.join(ROOT, 'upload-me.bin'), { force: true });
    api.dialogs = { openFiles: async () => [upFile], saveFile: async () => null };
    events.length = 0;
    const { sid } = await api.openSession(conn.id, 80, 24);
    try {
      await sleep(300);
      api.shellWrite(sid, 'rz\r');
      await waitFor(() => events.some((e) => e.type === 'done'), 20000, 'rz done');
      const done = events.find((e) => e.type === 'done');
      assert.ok(done.ok, done.msg);
      assert.ok(events.some((e) => e.type === 'progress'), 'should report progress');
      const got = fs.readFileSync(path.join(ROOT, 'upload-me.bin'));
      assert.equal(got.length, upBytes.length);
      assert.ok(got.equals(upBytes), 'bytes must match exactly');
    } finally { api.closeSession(sid); }
  });

  await t('sz · 终端输入 sz 下载文件，内容一致', async () => {
    const save = path.join(tmp, 'from-sz.txt');
    api.dialogs = { openFiles: async () => [], saveFile: async (name) => { assert.equal(name, 'hello.txt'); return save; } };
    events.length = 0;
    const { sid } = await api.openSession(conn.id, 80, 24);
    try {
      await sleep(300);
      api.shellWrite(sid, 'sz hello.txt\r');
      await waitFor(() => events.some((e) => e.type === 'done'), 20000, 'sz done');
      const done = events.find((e) => e.type === 'done');
      assert.ok(done.ok, done.msg);
      assert.equal(fs.readFileSync(save, 'utf8'), fs.readFileSync(path.join(ROOT, 'hello.txt'), 'utf8'));
    } finally { api.closeSession(sid); }
  });

  await t('rz · 用户取消选择文件不会卡死终端', async () => {
    api.dialogs = { openFiles: async () => [], saveFile: async () => null };
    events.length = 0;
    const text = [];
    const api2 = new Api(store, (ch, sid, d) => { if (ch === 'zm:event') events.push(d); if (ch === 'shell:data') text.push(d); });
    api2.dialogs = api.dialogs;
    const { sid } = await api2.openSession(conn.id, 80, 24);
    try {
      await sleep(300);
      api2.shellWrite(sid, 'rz\r');
      await waitFor(() => events.some((e) => e.type === 'done'), 20000, 'cancel done');
      await sleep(400);
      text.length = 0;
      api2.shellWrite(sid, 'pwd\r');
      await waitFor(() => text.join('').includes('/home/test'), 5000, 'terminal responsive after cancel');
    } finally { api2.closeSession(sid); }
  });

  await t('终端正常输出不受 rz/sz 检测影响（中文不乱码）', async () => {
    const text = [];
    const api3 = new Api(store, (ch, sid, d) => { if (ch === 'shell:data') text.push(d); });
    const { sid } = await api3.openSession(conn.id, 80, 24);
    try {
      await sleep(300);
      api3.shellWrite(sid, 'echo 你好世界\r');
      await waitFor(() => text.join('').includes('你好世界'), 5000, 'utf8 echo');
    } finally { api3.closeSession(sid); }
  });

  api.closeAll();
  console.log('\n=== ShellDeck v0.2 文件传输测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
