// Lock screen redesign (2026-12-01): dark / light / 跟随系统, first run, wrong password, lock
// screen picture from settings (separate from the workbench background). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain, nativeTheme } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const { Appearance } = require(path.join(APP, 'main', 'appearance'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's69-'));
const first = process.argv.includes('--first');
const s = new Store(tmp);
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
if (!first) { s.unlock('demo-master'); a.saveProject({ name: 'liteaiss', code: 'LITEAISS' }); s.save(); s.lock(); }
const look = new Appearance(tmp);
const PIC = process.env.PIC || 'C:/Windows/Web/Wallpaper/Windows/img0.jpg';
let pickSlot = [];
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
ipcMain.handle('bg:pick', (_e, slot) => { pickSlot.push(slot); return { ok: true, value: look.importImage(PIC, slot === 'lk' ? 'lk' : 'bg') }; });
ipcMain.handle('bg:read', (_e, n) => { const f = look.read(String(n)); return f ? `data:${f.mime};base64,${f.data.toString('base64')}` : null; });
ipcMain.handle('bg:clear', (_e, slot) => look.cleanup('', slot === 'lk' ? 'lk' : 'bg'));
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'update:info', 'update:busy', 'update:check']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots69'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  const shot = async (n) => { await wait(500); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  const setTheme = async (t) => { await js(`localStorage.setItem('sd.settings',JSON.stringify({...JSON.parse(localStorage.getItem('sd.settings')||'{}'),theme:'${t}'}));location.reload();`); await wait(1500); };
  const info = () => js(`const v=document.querySelector('.vault');return {vault:!!v,theme:document.documentElement.dataset.theme,
    time:v?.querySelector('.lk-time')?.textContent, date:v?.querySelector('.lk-date')?.textContent, st:v?.querySelector('.lk-id .st')?.textContent,
    inputs:v?.querySelectorAll('.lk-pill input').length, meter:!!v?.querySelector('.lk-meter'), ink:v&&getComputedStyle(v).color,
    pic:v?.classList.contains('has-pic'), foot:v?.querySelector('.lk-foot')?.textContent, oldBox:!!document.querySelector('.lock .box')}`);

  if (first) {
    await setTheme('dark');
    const i = await info();
    ok('first run: two fields, strength meter, 首次使用', i.inputs === 2 && i.meter && /首次使用/.test(i.st), i);
    await js(`const p=document.querySelector('#lkPw');p.value='abc12345X';p.dispatchEvent(new Event('input'));const q=document.querySelector('#lkPw2');q.value='abc';q.dispatchEvent(new Event('input'));q.dispatchEvent(new Event('blur'));`);
    await shot('first-dark');
    const lv = await js(`return document.querySelector('.lk-meter').dataset.lv+'|'+document.querySelector('#lkPw2M').textContent`);
    ok('meter shows level and mismatch message', /^[34]\|.*两次输入不一致/.test(lv), lv);
    await js(`const q=document.querySelector('#lkPw2');q.value='abc12345X';q.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(1500);`);
    const un = await js(`return {vault:!!document.querySelector('.vault'),app:!!document.querySelector('.app')}`);
    ok('creating the vault opens the workbench', !un.vault && un.app, un);
    console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`); app.exit(0); return;
  }

  // Dark
  await setTheme('dark');
  let i = await info();
  ok('dark: new lock screen, clock, date', i.vault && !i.oldBox && /^\d\d:\d\d$/.test(i.time) && /月.*日.*星期/.test(i.date) && i.theme === 'dark', i);
  ok('dark: light ink', i.ink === 'rgb(244, 247, 249)', i.ink);
  // 2026-12-02 (user): no 「ShellDeck · 保险库已锁定」 line, no 「为什么要主密码？」, no counts on the unlock screen.
  const hidden = await js(`const v=document.querySelector('.vault');return {id:!!v.querySelector('.lk-id'),more:!!v.querySelector('.lk-more'),foot:v.querySelector('.lk-foot').textContent.trim()}`);
  ok('unlock screen: brand line, 为什么要主密码 and counts hidden; footer only the version', !hidden.id && !hidden.more && /^v\d+\.\d+\.\d+$/.test(hidden.foot), hidden);
  await shot('lock-dark');
  // Wrong password: error message + invalid pill
  await js(`const p=document.querySelector('#lkPw');p.value='wrong-one';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(1200);`);
  const e = await js(`return {state:document.querySelector('.vault').dataset.state,msg:document.querySelector('#lkPwM').textContent,inv:document.querySelector('.lk-pill').dataset.invalid}`);
  ok('wrong password shows error', e.state === 'error' && e.msg.length > 2 && e.inv === 'true', e);
  await shot('lock-dark-error');
  // Light
  await setTheme('light');
  i = await info();
  ok('light theme: dark ink', i.theme === 'light' && i.ink === 'rgb(16, 20, 24)', i);
  await shot('lock-light');
  // System: follows nativeTheme
  nativeTheme.themeSource = 'light';
  await setTheme('system');
  i = await info();
  ok('跟随系统 (system light) -> light', i.theme === 'light', i.theme);
  nativeTheme.themeSource = 'dark'; await wait(600);
  i = await info();
  ok('跟随系统 switches live to dark', i.theme === 'dark', i.theme);
  await shot('lock-system-dark');

  // Unlock, set a lock screen picture in settings; the workbench background stays unset.
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  ok('unlock opens the workbench', await js(`return !!document.querySelector('.app') && !document.querySelector('.vault')`), '');
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='设置').click();await s(600);`);
  const sec = await js(`return [...document.querySelectorAll('.set-pane .sec')].map(x=>x.textContent)`);
  ok('settings has 背景图 and 锁屏背景图', sec.includes('背景图') && sec.includes('锁屏背景图'), sec);
  await js(`const sec=[...document.querySelectorAll('.set-pane .sec')].find(x=>x.textContent==='锁屏背景图');sec.nextElementSibling.querySelector('.btn.pri').click();await s(1200);`);
  const st2 = await js(`const v=JSON.parse(localStorage.getItem('sd.settings'));return {lockBg:v.lockBg,bgImage:v.bgImage,root:document.documentElement.classList.contains('has-bg')}`);
  ok('picked into the lock slot only', /^lk-/.test(st2.lockBg) && !st2.bgImage && !st2.root && pickSlot.includes('lk'), { st2, pickSlot });
  await js(`const sec=[...document.querySelectorAll('.set-pane .sec')].find(x=>x.textContent==='锁屏背景图');sec.scrollIntoView();`);
  await shot('settings-lockbg');
  // Lock: the picture shows.
  await js(`document.querySelector('.rail .lockb').click();await s(1500);`);
  i = await info();
  ok('lock screen shows the picture', i.pic, i);
  await shot('lock-pic-dark');
  await setTheme('light');
  await shot('lock-pic-light');
  // Workbench background is independent: removing the lock picture leaves files of the other slot.
  const files = fs.readdirSync(path.join(tmp, 'appearance'));
  ok('only an lk- file stored', files.length === 1 && files[0].startsWith('lk-'), files);
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
