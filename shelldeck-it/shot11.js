// Command library pre-fills ${key} from the selected Redis key.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's11d-')));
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
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const s = (await api.openSession(rd.id)).sid;
  await api.redisCreate(s, 'counter:pv:P00010', 'string', [['148372']], undefined, 'replace', '172.16.28.131-redis');
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const r = await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.kl .k','counter:pv:P00010').click();await s(1000);
    [...document.querySelectorAll('.cons-in .icon-btn')].find(b=>b.title==='命令库').click();await s(600);
    q('.cmd-card','查看 TTL').click();await s(800);
    const dialogs=[...document.querySelectorAll('.dlg-head b')].map(b=>b.textContent);
    return {input: document.querySelector('.cons-in input').value, dialogs};`);
  console.log('RESULT ' + JSON.stringify(r));
  console.log('DONE');
  app.quit();
});
app.on('window-all-closed', () => app.quit());
