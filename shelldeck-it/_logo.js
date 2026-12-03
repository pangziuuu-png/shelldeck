const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 30000);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'lg-'))); s.unlock('demo-master');
const a = new Api(s, () => {}); a.saveProject({ name: 'liteaiss', code: 'LITEAISS' }); s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 1100, height: 700, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await new Promise((r) => setTimeout(r, 800));
  const k = (await win.webContents.capturePage()).getSize().width / (await win.webContents.executeJavaScript('innerWidth'));
  const lock = await win.webContents.capturePage();
  fs.writeFileSync(path.join(__dirname, 'shots53', 'logo-lock.png'), lock.crop({ x: 0, y: 0, width: lock.getSize().width, height: lock.getSize().height }).toPNG());
  await win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);})()`);
  for (const theme of ['dark', 'light']) {
    await win.webContents.executeJavaScript(`document.documentElement.setAttribute('data-theme','${theme}')`);
    await new Promise((r) => setTimeout(r, 300));
    const img = await win.webContents.capturePage();
    fs.writeFileSync(path.join(__dirname, 'shots53', `logo-${theme}.png`), img.crop({ x: 0, y: 0, width: Math.round(360 * k), height: Math.round(38 * k) }).resize({ width: 1080, quality: 'best' }).toPNG());
  }
  console.log('marks', await win.webContents.executeJavaScript(`document.querySelectorAll('.logo .logo-mk').length`));
  app.quit();
});
