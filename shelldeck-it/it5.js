// Integration tests: remote file edit — download, editor save, auto upload back.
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
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.message}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (cond, ms, what) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return; await sleep(50); } throw new Error(`timeout: ${what}`); };

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'it5-'));
  const store = new Store(path.join(tmp, 'data'));
  store.unlock('test-master');
  const events = [];
  const api = new Api(store, (ch, ev) => { if (ch === 'edit:event') events.push(ev); });
  const opened = [];
  api.openPath = async (p) => { opened.push(p); }; // stand-in for the OS default editor
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT5' });
  const env = store.data.envs.find((e) => e.kind === 'dev');
  const conn = api.saveConnection({ id: '', envId: env.id, name: 'box', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 });

  const remoteRel = 'conf/nginx.conf';
  fs.mkdirSync(path.join(ROOT, 'conf'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, remoteRel), 'worker_processes 1;\n');

  let local, editId;
  await t('打开：下载到本地临时文件并调用默认编辑器', async () => {
    const { sid } = await api.openSession(conn.id, 80, 24);
    global.SID = sid;
    const r = await api.editOpen(sid, '/' + remoteRel);
    local = r.local; editId = r.id;
    assert.equal(path.basename(local), 'nginx.conf', 'keeps file name for syntax highlighting');
    assert.equal(fs.readFileSync(local, 'utf8'), 'worker_processes 1;\n');
    assert.deepEqual(opened, [local]);
  });

  await t('编辑器原地保存 → 自动上传', async () => {
    events.length = 0;
    fs.writeFileSync(local, 'worker_processes 4;\n# 中文注释\n');
    await waitFor(() => events.some((e) => e.type === 'uploaded'), 8000, 'upload');
    assert.equal(fs.readFileSync(path.join(ROOT, remoteRel), 'utf8'), 'worker_processes 4;\n# 中文注释\n');
  });

  await t('编辑器“写临时文件再改名”方式保存 → 也能上传', async () => {
    events.length = 0;
    const tmpSave = local + '.swp-tmp';
    fs.writeFileSync(tmpSave, 'worker_processes auto;\n');
    fs.renameSync(tmpSave, local);
    await waitFor(() => events.some((e) => e.type === 'uploaded'), 8000, 'upload after rename');
    assert.equal(fs.readFileSync(path.join(ROOT, remoteRel), 'utf8'), 'worker_processes auto;\n');
  });

  await t('内容没变（只碰了一下文件）→ 不重复上传', async () => {
    events.length = 0;
    const now = new Date();
    fs.utimesSync(local, now, now);
    fs.writeFileSync(local, fs.readFileSync(local));
    await sleep(1500);
    assert.equal(events.filter((e) => e.type === 'uploaded').length, 0);
  });

  await t('上传不留下临时文件', async () => {
    const left = fs.readdirSync(path.join(ROOT, 'conf')).filter((f) => f.includes('shelldeck-'));
    assert.deepEqual(left, []);
  });

  await t('重复打开同一文件 → 复用同一份本地副本', async () => {
    const r = await api.editOpen(global.SID, '/' + remoteRel);
    assert.equal(r.id, editId);
  });

  await t('只读连接：修改不上传并提示', async () => {
    const ro = api.saveConnection({ ...conn, id: '', name: 'box-ro', readOnly: true });
    const { sid } = await api.openSession(ro.id, 80, 24);
    const r = await api.editOpen(sid, '/hello.txt');
    events.length = 0;
    const before = fs.readFileSync(path.join(ROOT, 'hello.txt'), 'utf8');
    fs.writeFileSync(r.local, 'tampered\n');
    await waitFor(() => events.some((e) => e.type === 'error'), 8000, 'error event');
    assert.match(events.find((e) => e.type === 'error').msg, /只读/);
    assert.equal(fs.readFileSync(path.join(ROOT, 'hello.txt'), 'utf8'), before);
    api.closeSession(sid);
    api.deleteConnection(ro.id);
  });

  await t('关闭会话 → 清理本地临时副本', async () => {
    api.closeSession(global.SID);
    await sleep(200);
    assert.equal(fs.existsSync(local), false);
  });

  api.closeAll();
  console.log('\n=== ShellDeck 远程编辑测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
