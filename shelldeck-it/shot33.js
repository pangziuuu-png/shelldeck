// Design mock for a custom background image: inject CSS into the real app (no code changes yet).
// Variants: light theme, dark theme; overlay strength.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const IMG = 'data:image/png;base64,' + fs.readFileSync(process.argv[process.argv.length - 1]).toString('base64');
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's33-'))); s.unlock('demo-master');
let win;
const api = new Api(s, () => {});
api.saveProject({ name: 'liteaiss' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
api.saveConnection({ id: '', envId: env('test').id, name: '172.16.28.131-ssh', type: 'ssh', host: '172.16.28.131', port: 22, username: 'root', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
api.saveConnection({ id: '', envId: env('prod').id, name: '172.16.28.54', type: 'ssh', host: '172.16.28.54', port: 22, username: 'root', authMethod: 'password', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => console.log('JSERR ' + e));
const out = path.join(__dirname, '..', 'design');
async function shot(name) { fs.writeFileSync(path.join(out, name + '.png'), (await win.webContents.capturePage()).toPNG()); }
// The mock: every panel colour becomes translucent, the image sits on body.
const css = (alpha, theme) => {
  const base = theme === 'light' ? '255,255,255' : '15,17,21';
  const a = (x) => `rgba(${base},${Math.min(1, x).toFixed(2)})`;
  return `
  body{background:url("${IMG}") center/cover no-repeat fixed !important}
  :root[data-theme]{--bg:${a(alpha)};--bg-1:${a(alpha + .05)};--bg-2:${a(alpha + .1)};--bg-3:${a(alpha + .1)};--bg-4:${a(alpha + .05)};--bg-deep:${a(alpha - .1)};--bg-term:${a(alpha + .02)};--status-bg:${a(alpha + .05)}}
  .app,.main,.tabs,.side,.rail{backdrop-filter:blur(2px)}
  .sg,.mask .dlg,.ctx{background:${theme === 'light' ? '#fff' : '#14181e'}!important}`;
};
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  await js(`q('.side .grp.api-node','接口').click();await s(900);`);
  await js(`const u=document.querySelector('.ap-url');u.value='https://172.16.28.54:10002/avs/v2/api/rights/app/list';u.dispatchEvent(new Event('input'));`);
  for (const [theme, alpha, name] of [['light', 0.72, 'v20-bg-light'], ['dark', 0.80, 'v20-bg-dark'], ['light', 0.45, 'v20-bg-light-strong']]) {
    await js(`document.documentElement.dataset.theme='${theme}';let st=document.getElementById('mock');if(!st){st=document.createElement('style');st.id='mock';document.head.append(st);}st.textContent=${JSON.stringify(css(alpha, theme))};await s(500);`);
    await shot(name);
  }
  console.log('DONE');
  app.quit();
});
