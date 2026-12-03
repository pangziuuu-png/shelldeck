// Screenshots for round 3: auto-reconnect, session log, Xshell import, settings.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
app.disableHardwareAcceleration();

// A fake Xshell Sessions tree for the import dialog.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's3-'));
const sessions = path.join(tmp, 'Sessions');
const u16 = (s) => Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(s, 'utf16le')]);
const xsh = (h, p, u, extra = '') => u16(`[CONNECTION]\r\nHost=${h}\r\nPort=${p}\r\nProtocol=SSH\r\n[CONNECTION:AUTHENTICATION]\r\nUserName=${u}\r\nPassword=enc\r\n${extra}`);
fs.mkdirSync(path.join(sessions, '某银行数据平台', '生产'), { recursive: true });
fs.writeFileSync(path.join(sessions, '某银行数据平台', '生产', 'hadoop-nn01.xsh'), xsh('10.30.1.11', 22, 'hdfs'));
fs.writeFileSync(path.join(sessions, '某银行数据平台', '生产', 'hadoop-nn02.xsh'), xsh('10.30.1.12', 22, 'hdfs'));
fs.writeFileSync(path.join(sessions, '某银行数据平台', 'bastion.xsh'), xsh('118.24.6.9', 60022, 'ops', 'UserKey=id_rsa_bank\r\n'));
fs.writeFileSync(path.join(sessions, '核心交换机.xsh'), u16('[CONNECTION]\r\nHost=10.0.0.1\r\nProtocol=TELNET\r\n'));
fs.writeFileSync(path.join(sessions, '个人VPS.xsh'), xsh('47.96.1.20', 22, 'root'));

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's3d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.dialogs = { openFiles: async () => [], saveFile: async () => null };
api.openPath = async () => undefined;
const xshDefault = api.xshDefaultDirs;
api.xshDefaultDirs = () => [sessions];
void xshDefault;
const k = api.importCert('prod-key', userKey); const keyId = k[k.length - 1].id;
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
api.saveConnection({ id: '', envId: prod.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
store.save(); store.lock();

for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots3'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots3', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1480, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);

  // 1. Xshell import preview
  await js(`[...document.querySelectorAll('.side h4 span span')].find(x=>x.textContent.includes('导入')).click();await s(1200);`);
  await shot('01-xshell-import');
  await js(`[...document.querySelectorAll('.mask .btn.pri')].pop().click();await s(1200);`);
  await shot('02-after-import');

  // 2. Terminal: start recording, then simulate a network drop → auto reconnect
  await js(`const row=[...document.querySelectorAll('.side .h.i2')].find(r=>r.textContent.includes('app-01'));row.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    [...document.querySelectorAll('.term-tools button')].find(b=>b.textContent.includes('录制')).click();await s(600);`);
  for (const ch of '__drop') { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(30); }
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
  win.webContents.sendInputEvent({ type: 'char', keyCode: '\r' });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await wait(1200);
  await shot('03-reconnecting');
  await wait(3500);
  await shot('04-reconnected');

  // 3. Settings: reconnect + log section
  await js(`[...document.querySelectorAll('.rail div')].find(d=>d.title==='设置').click();await s(600);
    const b=document.querySelector('.set-body');b&&b.scrollTo(0,9999);await s(300);`);
  await shot('05-settings-log');

  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
