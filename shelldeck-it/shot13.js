// Reproduce the restart: several tabs restored at once. Every tab type must
// render alone (no other pane visible) and fill the area.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
app.disableHardwareAcceleration();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's13d-'));
const store = new Store(dir);
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
const base = { id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
const certs = api.importCert('k', userKey);
const conns = [
  api.saveConnection({ ...base, name: 'ssh', type: 'ssh', port: ports.ssh, username: 'test', authMethod: 'key', keyId: certs[certs.length - 1].id }),
  api.saveConnection({ ...base, name: 'redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw'),
  api.saveConnection({ ...base, name: 'mysql', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, ''),
  api.saveConnection({ ...base, name: 'es', type: 'es', port: 19200, username: 'elastic', es: { auth: 'basic' } }, ES_PW),
  api.saveConnection({ ...base, name: 'zk', type: 'zk', port: 12181, zk: {} }),
  api.saveConnection({ ...base, name: 'kafka', type: 'kafka', port: 19092, kafka: { sasl: 'none' } }),
];
// Pretend these were open when the app last closed.
// Same as the user's screenshot: two SSH tabs and two Redis tabs of one connection.
store.data.openTabs = [conns[0].id, conns[0].id, conns[1].id, conns[1].id, ...conns.slice(2).map((c) => c.id)];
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
  fs.mkdirSync(path.join(__dirname, 'shots13'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots13', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('CONSOLE ' + msg); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  if (process.env.ZOOM) win.webContents.setZoomFactor(Number(process.env.ZOOM));
  await wait(700);
  // Light theme like the user's, and stale split sizes from older versions.
  await js(`localStorage.clear();localStorage.setItem('sd.settings',JSON.stringify({theme:'light'}));localStorage.setItem('sd.split.redis.cons','230');localStorage.setItem('sd.split.sql.editor','240');location.reload();`).catch(() => undefined);
  await wait(1500);
  await js(`const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(5000);`);
  const res = [];
  const tabs = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent.trim())`);
  for (let i = 0; i < tabs.length; i++) {
    const r = await js(`const t=document.querySelectorAll('.tabs .tab')[${i}];t.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));t.click();await s(1500);
      const vis=[...document.querySelectorAll('.pane')].filter(p=>getComputedStyle(p).display!=='none');
      const area=document.querySelector('.main').getBoundingClientRect();
      const p=vis[0]?.getBoundingClientRect();
      return {tab:t.textContent.trim().slice(0,20),visible:vis.length,cls:vis.map(v=>v.className.split(' ').find(c=>c.endsWith('-pane')||c.endsWith('pane2'))),fillsW:p?Math.round(p.width)+'/'+Math.round(area.width):null,fillsH:p?Math.round(p.height):null};`);
    res.push(r);
    await shot(String(i).padStart(2, '0'));
  }
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
