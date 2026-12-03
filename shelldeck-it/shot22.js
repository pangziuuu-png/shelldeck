// v0.13.2 export: pick a folder (no file name to type), generated name, numbered on repeat, persistent result.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 's22o-'));
const GONE = path.join(OUT, 'deleted-later');
fs.mkdirSync(GONE);
const base = (envId, name, x = {}) => ({ id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...x });
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's22-'))); s.unlock('demo-master');
const api = new Api(s, () => {});
// Project name with characters Windows forbids in file names.
api.saveProject({ name: 'lite/aiss:v2' });
const env = s.data.envs[0];
api.saveConnection(base(env.id, 'app-01'), 'pw');
// Stale jump reference that must not break the export.
s.data.connections.push({ ...base(env.id, 'stale', { jumpChain: ['gone'] }), id: 'stale-1' });
s.save(); s.lock();
let pickTo = GONE;
const shown = [];
api.dialogs = {
  openFiles: async () => [], saveFile: async () => null, openPack: async () => null,
  pickDir: async () => pickTo,
  showItem: (f) => shown.push(f),
};
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
let win;
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots22'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots22', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const msg = () => js(`return document.querySelector('.mask .pk-ok, .mask .pk-err, .mask .pk-info')?.textContent ?? 'NONE';`);
const dirShown = () => js(`return document.querySelector('.mask .pk-dir')?.textContent;`);
const exportClick = () => js(`q('.mask .btn.pri','导出').click();await s(1200);`);
const changeDir = () => js(`q('.mask .btn','更改文件夹').click();await s(400);`);
const openDialog = () => js(`const g=document.querySelector('.side .grp');g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:90}));await s(200);[...document.querySelectorAll('.ctxmenu .mi')].find(x=>x.textContent.includes('导出项目')).click();await s(800);`);
const fillPass = () => js(`const [p1,p2]=document.querySelectorAll('.mask input[type=password]');for(const p of [p1,p2]){p.value='export-pass-1';p.dispatchEvent(new Event('input'))}`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  const res = {};
  await openDialog();
  res.defaultDir = await dirShown();
  res.nameHint = await js(`return [...document.querySelectorAll('.mask .d')].find(x=>x.textContent.includes('文件名'))?.textContent;`);
  res.noSaveDialogButton = await js(`return q('.mask .btn.pri','导出')?.textContent;`);
  await exportClick(); res.noPass = await msg();
  await fillPass();
  // Folder that is deleted after being picked -> clear error.
  await changeDir(); fs.rmdirSync(GONE);
  await exportClick(); res.missingDir = await msg();
  // Real folder: export twice -> second file is numbered, first is not overwritten.
  pickTo = OUT; await changeDir(); res.changedDir = await dirShown();
  await exportClick(); res.first = await msg();
  await shot('01-export-success');
  await exportClick(); res.second = await msg();
  res.files = fs.readdirSync(OUT).filter((f) => f.endsWith('.sdpack')).sort();
  await js(`q('.mask .pk-ok .btn','打开所在文件夹').click();await s(300);`);
  res.revealed = shown.map((f) => path.basename(f));
  await wait(4000); res.stillVisibleAfter4s = (await msg()).startsWith('✓');
  // Reopen: remembers the folder.
  await js(`q('.mask .btn','关闭').click();await s(300);`);
  await openDialog(); res.rememberedDir = (await dirShown()) === OUT;
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  app.quit();
});
app.on('window-all-closed', () => app.quit());
