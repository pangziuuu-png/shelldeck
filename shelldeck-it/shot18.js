// Rail highlight follows the active tab; read-only chip is not a fullscreen overlay.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's18d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, name: 'redis-ro', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots18'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots18', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));const railOn=()=>[...document.querySelectorAll('.rail>.rb.on')].map(x=>x.title);${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const res = {};
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  res.atOverview = await js(`return railOn();`); // overview active -> 连接 lit
  // Open the read-only redis connection tab.
  await js(`q('.side .h.i2','redis-ro').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  res.atConn = await js(`return railOn();`); // connection active -> nothing lit
  // The read-only chip must be a small inline badge, not a fullscreen overlay.
  res.chip = await js(`const c=[...document.querySelectorAll('.chip.ro')].find(x=>x.offsetParent);if(!c)return {found:false};const r=c.getBoundingClientRect();return {found:true,w:Math.round(r.width),h:Math.round(r.height),fixed:getComputedStyle(c).position};`);
  await shot('01-conn-active');
  // Open cert center, then close overview; cert button stays lit while on cert tab.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.includes('证书')).click();await s(600);`);
  res.atCert = await js(`return railOn();`);
  // Close the overview tab, then confirm rail state still matches the active (cert) tab.
  await js(`const ov=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('总览'));if(ov)ov.querySelector('.x').click();await s(400);`);
  res.afterCloseOverview = await js(`return railOn();`);
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
