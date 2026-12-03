// Measures widths in the forwards pane to find what forces it wider than the window.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync('ports.json', 'utf8'));
const userKey = fs.readFileSync('user_key', 'utf8');
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ms-')));
store.unlock('demo-master');
let win;
const api = new Api(store, () => {});
const k = api.importCert('k', userKey); const keyId = k[k.length - 1].id;
api.saveProject({ name: 'P' });
const env = store.data.envs[0];
const j = api.saveConnection({ id: '', envId: env.id, name: 'jump-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
store.data.forwards = [];
api.fwSave({ id: '', name: 'Nacos 控制台', via: [j.id], targetHost: '127.0.0.1', targetPort: 18080, localPort: 18848, autoStart: false, openBrowser: false });
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'shot:take', 'os:openLocal']) ipcMain.handle(c, () => null);
const DRV = `(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));
  const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1200);
  [...document.querySelectorAll('.rail div')].find(d=>d.title==='端口转发').click();await s(900);
  const out=[];const vw=window.innerWidth;out.push('viewport='+vw);
  for(const sel of ['.main','.tabs','#root > .app','.body','.pane.on','.fw-pane','.fw-pane > div','.fw-pane .card','.fw-pane table','.fw-pane .flow']){
    const e=document.querySelector(sel); if(!e){out.push(sel+' MISSING');continue;}
    const r=e.getBoundingClientRect();out.push(sel+' w='+Math.round(r.width)+' scrollW='+e.scrollWidth+' right='+Math.round(r.right));
  }
  return out.join('\\n');})()`;
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1480, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await new Promise((r) => setTimeout(r, 600));
  console.log('MEASURE\n' + (await win.webContents.executeJavaScript(DRV)));
  app.quit();
});
app.on('window-all-closed', () => app.quit());
