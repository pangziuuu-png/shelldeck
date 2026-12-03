// Redis console: collapsed by default, opens after a command, collapses again.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's10d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
const rd = api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, name: '172.16.28.131-redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');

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
  fs.mkdirSync(path.join(__dirname, 'shots10'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots10', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const s = (await api.openSession(rd.id)).sid;
  for (let i = 1; i <= 6; i++) await api.redisCreate(s, `cart:U0000${i}`, 'hash', [['P00095', JSON.stringify({ qty: 2, price: 7866.74, name: '波司登羽绒服' })], ['P00082', JSON.stringify({ qty: 1, price: 2429.6, name: '戴尔 XPS 15' })]], 78000, 'replace', '172.16.28.131-redis');
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.kl .k','cart:U00002').click();await s(1200);`);
  await shot('01-collapsed');
  await js(`const i=document.querySelector('.cons-in input');i.value='MEMORY USAGE cart:U00002';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(800);
    i.value='OBJECT ENCODING cart:U00002';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(800);`);
  await shot('02-after-command');
  const st = await js(`return {open: !document.querySelector('.det-mid').classList.contains('out-closed'), lines: document.querySelector('.cons-out .out').children.length};`);
  await js(`q('.cons-oh .icon-btn','收起').click();await s(400);`);
  const st2 = await js(`return {open: !document.querySelector('.det-mid').classList.contains('out-closed')};`);
  console.log('STATE ' + JSON.stringify({ afterCmd: st, afterCollapse: st2 }));
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
