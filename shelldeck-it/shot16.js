// Regression: switching request method keeps replacing the example body until the user edits it.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
app.disableHardwareAcceleration();
const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's16d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, name: 'es', type: 'es', port: 19200, username: 'elastic', es: { auth: 'basic' } }, ES_PW);
store.save(); store.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};const setM=(v)=>{const sel=document.querySelector('.es-meth');sel.value=v;sel.dispatchEvent(new Event('change'));};const ed=()=>document.querySelector('.es-ed');${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1400, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const res = await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','es').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);
    const out={};
    out.startEmpty = ed().value.trim()==='';           // GET default: body empty
    setM('POST');await s(200); out.post = ed().value.includes('query');   // switch fills POST example
    setM('PUT');await s(200);  out.put = ed().value.includes('mappings')||ed().value.includes('settings'); // switches again without clearing first
    setM('GET');await s(200);  out.getBack = ed().value; out.getBackPath = document.querySelector(".es-qbar input").value; // GET example has empty body
    // Now type a custom body, then switch: must be kept.
    setM('POST');await s(200); ed().value='{"my":"own"}';ed().dispatchEvent(new Event('input',{bubbles:true}));
    setM('PUT');await s(200);  out.keepsUserBody = ed().value==='{"my":"own"}';
    return out;`);
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
