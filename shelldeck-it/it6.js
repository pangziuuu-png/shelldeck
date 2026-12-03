// Integration test: Xshell import end to end (scan a Sessions tree, import, verify connections).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.message}`); }
}
const utf16 = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
const xsh = (host, port, user, extra = '') => utf16(`[SessionInfo]\r\nVersion=7.0\r\n[CONNECTION]\r\nHost=${host}\r\nPort=${port}\r\nProtocol=SSH\r\n${extra}[CONNECTION:AUTHENTICATION]\r\nUserName=${user}\r\nPassword=ZW5jcnlwdGVkLWJsb2I=\r\n`);

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'it6-'));
  const sessions = path.join(tmp, 'Sessions');
  fs.mkdirSync(path.join(sessions, '智慧园区', '生产'), { recursive: true });
  fs.mkdirSync(path.join(sessions, '银行平台'), { recursive: true });
  fs.writeFileSync(path.join(sessions, '智慧园区', '生产', 'app-01.xsh'), xsh('10.20.2.11', 22, 'deploy'));
  fs.writeFileSync(path.join(sessions, '智慧园区', 'jump.xsh'), xsh('222.18.4.9', 2222, 'ops'));
  fs.writeFileSync(path.join(sessions, '银行平台', 'db.xsh'), xsh('10.9.0.5', 22, 'root'));
  fs.writeFileSync(path.join(sessions, 'router.xsh'), utf16('[CONNECTION]\r\nHost=192.168.1.1\r\nProtocol=TELNET\r\n'));
  fs.writeFileSync(path.join(sessions, 'mine.xsh'), xsh('1.2.3.4', 22, 'me'));

  const store = new Store(path.join(tmp, 'data'));
  store.unlock('test-master');
  const api = new Api(store, () => {});

  let scanned;
  await t('扫描：读到全部 .xsh，子文件夹变成分组', async () => {
    scanned = api.xshScan(sessions);
    assert.equal(scanned.length, 5);
    const app = scanned.find((s) => s.name === 'app-01');
    assert.equal(app.group, '智慧园区/生产');
    assert.equal(app.host, '10.20.2.11');
    assert.equal(scanned.find((s) => s.name === 'router').skip !== undefined, true, 'telnet skipped');
  });

  await t('扫描结果不包含 Xshell 加密后的密码', async () => {
    assert.ok(!JSON.stringify(scanned).includes('ZW5jcnlwdGVk'));
  });

  await t('导入：按顶层文件夹建项目，放进测试环境，不导入密码', async () => {
    const r = api.xshImport(scanned, '个人');
    assert.equal(r.added, 4);
    const d = store.data;
    const proj = (n) => d.projects.find((p) => p.name === n);
    assert.ok(proj('智慧园区') && proj('银行平台') && proj('个人'));
    const app = d.connections.find((c) => c.host === '10.20.2.11');
    assert.equal(app.name, '生产/app-01');
    assert.equal(d.envs.find((e) => e.id === app.envId).kind, 'test');
    assert.equal(app.port, 22);
    assert.equal(app.username, 'deploy');
    assert.equal(api.hasPassword(app.id), false, 'no password imported');
    assert.equal(d.connections.find((c) => c.host === '222.18.4.9').port, 2222);
  });

  await t('重复导入：跳过已存在的连接', async () => {
    const r = api.xshImport(scanned, '个人');
    assert.equal(r.added, 0);
    assert.equal(r.dup, 4);
  });

  console.log('\n=== ShellDeck Xshell 导入测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
