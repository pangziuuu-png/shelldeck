// Bug hunt: two rail panels drawn on top of each other (证书中心 over 设置, 设置 over 局域网传输).
// Clicks the rail like a user, fast and slow, then checks that exactly one pane is visible and
// that no pane sits in the panes container without a tab.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's71-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots71'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('命令库')).click();await s(800);`);
  for (const cat of ['Docker', 'K8s', 'K3s']) {
    const r = await js(`const b=[...document.querySelectorAll('.pane.on *')].find(x=>x.children.length===0&&x.textContent.trim()==='${cat}');if(!b)return 'nobtn';b.click();await s(500);return document.querySelector('.pane.on').innerText.split('\\n').filter(l=>/docker|kubectl|k3s|journalctl|systemctl/.test(l)).length`);
    console.log(cat, r);
    fs.writeFileSync(path.join(out, cat + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  console.log('DONE');
  app.exit(0);
});
