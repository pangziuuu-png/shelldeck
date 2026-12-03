// Screenshots of the real v0.2 UI against the live test servers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const http = require('http');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
app.disableHardwareAcceleration();

const web = http.createServer((q, r) => { r.end('ok'); });
web.listen(18080, '127.0.0.1');

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's2-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.dialogs = { openFiles: async () => [], saveFile: async () => null };
const certs = api.importCert('prod-key', userKey);
const keyId = certs[certs.length - 1].id;
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
const mk = (name) => api.saveConnection({ id: '', envId: prod.id, name, type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
const jump = mk('jump-01');
for (const n of ['app-01', 'app-02', 'app-03', 'app-04']) mk(n);
api.saveConnection({ id: '', envId: prod.id, name: 'redis-cluster', type: 'redis', host: '127.0.0.1', port: ports.redis, username: '', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, redis: { mode: 'standalone' } }, 'redispw');
// Port forwards: one real (running), others for the list.
store.data.forwards = [];
api.fwSave({ id: '', name: 'Nacos 控制台', via: [jump.id], targetHost: '127.0.0.1', targetPort: 18080, localPort: 18848, autoStart: true, openBrowser: false });
api.fwSave({ id: '', name: 'Kibana', via: [jump.id], targetHost: '127.0.0.1', targetPort: 18080, localPort: 15601, autoStart: false, openBrowser: false });
api.fwSave({ id: '', name: 'MySQL（给 Navicat 用）', via: [jump.id], targetHost: '127.0.0.1', targetPort: ports.mysql.port, localPort: 13306, autoStart: false, openBrowser: false });
store.save();
store.lock();

for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal']) ipcMain.handle(c, () => null);

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots2'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots2', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1480, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);

  // 1. Settings page (dark)
  await js(`[...document.querySelectorAll('.rail div')].find(d=>d.title==='设置').click();await s(600);`);
  await shot('01-settings');
  // 2. Shortcut editor with recording + conflict
  await js(`[...document.querySelectorAll('.set-nav div')][1].click();await s(300);
    [...document.querySelectorAll('.keys-tbl tr')].find(r=>r.textContent.includes('复制当前会话')).click();await s(300);`);
  await shot('02-keys');
  await js(`window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);`);

  // 3. Port forwards (Nacos auto-started on unlock)
  await js(`[...document.querySelectorAll('.rail div')].find(d=>d.title==='端口转发').click();await s(1500);`);
  await shot('03-forwards');

  // 4. Open 4 app sessions, then sync split
  await js(`const rows=[...document.querySelectorAll('.side .h.i2')];
    for(const n of ['app-01','app-02','app-03','app-04']){rows.find(r=>r.textContent.includes(n)).dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(500);}
    await s(1500);`);
  // tab context menu on app-01
  await js(`const t=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('app-01'));const r=t.getBoundingClientRect();
    t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:r.left+40,clientY:r.bottom+2}));await s(400);`);
  await shot('04-tabmenu');
  await js(`[...document.querySelectorAll('.ctxmenu .mi')].find(m=>m.textContent.includes('多会话同步')).click();await s(3500);`);
  // Type a command into the first cell: it should appear in all synced cells.
  await js(`const ta=document.querySelector('.split-pane .cell textarea');ta&&ta.focus();await s(200);`);
  for (const ch of 'systemctl status nginx') {
    win.webContents.sendInputEvent({ type: 'char', keyCode: ch });
    await wait(25);
  }
  await wait(1200);
  await shot('05-sync');

  // 6. Light theme
  await js(`[...document.querySelectorAll('.rail div')].find(d=>d.title==='设置').click();await s(400);
    [...document.querySelectorAll('.set-nav div')][0].click();await s(200);
    [...document.querySelectorAll('.th')][1].click();await s(500);
    const t=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('分屏'));t&&t.click();await s(800);`);
  await shot('06-light');
  await js(`[...document.querySelectorAll('.rail div')].find(d=>d.title==='设置').click();await s(500);`);
  await shot('07-light-settings');

  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
