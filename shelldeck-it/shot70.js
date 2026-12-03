// Auto-lock (2026-12-01): default 'os' locks when Windows locks; 'off' ignores it; 'idle' locks
// after N minutes of system idle time. The OS lock and idle time are simulated from main.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's70-'));
const s = new Store(tmp); s.unlock('demo-master');
let win, idle = 0;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('sys:idle', () => idle);
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots70'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  const unlock = () => js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  const locked = () => js(`return !!document.querySelector('.vault') && !document.querySelector('#root .app')`);
  const set = (p) => js(`localStorage.setItem('sd.settings',JSON.stringify({...JSON.parse(localStorage.getItem('sd.settings')||'{}'),...${JSON.stringify(p)}}));location.reload();await s(1500);`);

  await unlock();
  ok('unlocked', !(await locked()), '');
  // Default: 'os'.
  const def = await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='设置').click();await s(600);
    return [...document.querySelectorAll('input[name=alk]')].map(x=>x.checked)`);
  ok('settings: 自动锁定 present, default = 电脑锁屏时一起锁定', JSON.stringify(def) === '[false,true,false]', def);
  await js(`[...document.querySelectorAll('.set-pane b')].find(b=>b.textContent==='自动锁定').scrollIntoView({block:'center'});`);
  await wait(300); fs.writeFileSync(path.join(out, 'settings.png'), (await win.webContents.capturePage()).toPNG());
  win.webContents.send('sys:lock'); await wait(1500);
  ok('Windows lock -> ShellDeck locks (default)', await locked(), '');
  await unlock();
  // Off: ignored.
  await set({ autoLock: 'off' }); await unlock();
  win.webContents.send('sys:lock'); await wait(1500);
  ok('off: Windows lock ignored', !(await locked()), '');
  // Idle: 5 min, idle 120s -> stays; idle 301s -> locks within one 15s tick.
  await set({ autoLock: 'idle', autoLockMin: 5 }); await unlock();
  idle = 120; await wait(16000);
  ok('idle 2 min of 5: stays unlocked', !(await locked()), '');
  win.webContents.send('sys:lock'); await wait(1200);
  ok('idle mode: Windows lock alone does not lock', !(await locked()), '');
  idle = 301; await wait(16000);
  ok('idle 5 min: locks', await locked(), '');
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
