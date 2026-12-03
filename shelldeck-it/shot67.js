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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's67-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'update:check']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots67'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  const state = () => js(`const panes=[...document.querySelectorAll('#root .main > div:nth-child(2) > *')];
    const vis=panes.filter(p=>getComputedStyle(p).display!=='none');
    return {tabs:[...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent.trim()), panes:panes.length, visible:vis.map(p=>p.className)}`);
  const rail = await js(`return [...document.querySelectorAll('.rail .rb')].map(b=>b.title).filter(Boolean)`);
  console.log('rail', JSON.stringify(rail));
  let bad = 0;
  const check = async (label) => {
    const st = await state();
    const ok = st.visible.length === 1 && st.panes === st.tabs.length;
    if (!ok) { bad++; console.log('BAD', label, JSON.stringify(st)); await new Promise((r) => setTimeout(r, 200)); fs.writeFileSync(path.join(out, `bad-${bad}.png`), (await win.webContents.capturePage()).toPNG()); }
    return ok;
  };
  const click = (t) => js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title===${JSON.stringify(t)})?.click();`);
  const names = rail.filter((t) => !/锁定|lock/i.test(t));
  // Slow: one click per panel, settle.
  for (const t of names) { await click(t); await wait(500); await check(`slow ${t}`); }
  // Fast: no waits between clicks.
  for (let r = 0; r < 3; r++) for (const t of names) { await click(t); await check(`fast r${r} ${t}`); }
  // Double click on the same rail button, and alternating pairs.
  for (const [x, y] of [['证书中心', '设置'], ['设置', '局域网传输'], ['证书中心', '局域网传输']]) {
    const tx = names.find((n) => n.startsWith(x)), ty = names.find((n) => n.startsWith(y));
    for (let i = 0; i < 6; i++) { await click(tx); await click(ty); }
    await wait(300); await check(`pair ${x}/${y}`);
    await click(tx); await click(tx); await wait(300); await check(`double ${x}`);
  }
  // Pop a rail panel out to its own window, switch to another panel in the main window, then close
  // the pop-out: the returning pane must not stay visible over the active one.
  for (const [x, y] of [['设置', '局域网传输'], ['证书中心', '设置']]) {
    const tx = names.find((n) => n.startsWith(x)), ty = names.find((n) => n.startsWith(y));
    await click(tx); await wait(400);
    await js(`const t=[...document.querySelectorAll('.tabs .tab')].find(t=>t.classList.contains('on'));t.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:60}));await s(250);
      [...document.querySelectorAll('.ctxmenu .mi, .ctxmenu > *')].find(x=>x.textContent.includes('独立窗口'))?.click();await s(1500);`);
    const pops = BrowserWindow.getAllWindows().filter((w) => w !== win);
    console.log('popped', x, pops.length);
    // Back in the main window, open another panel next to the popped one.
    await js(`[...document.querySelectorAll('.tabs .tab')].find(t=>!t.classList.contains('popped'))?.click();await s(300);`);
    await click(ty); await wait(400);
    for (const w of pops) w.close();
    await wait(1200);
    await check(`after pop-out return ${x} (active ${y})`);
    await click(names[0]); await wait(300); await check(`after pop-out return then ${names[0]}`);
  }
  // Lock with a rail panel open, unlock, open another panel: the old pane must be gone.
  for (const [x, y] of [['设置', '证书中心'], ['局域网传输', '设置'], ['证书中心', '设置']]) {
    const tx = names.find((n) => n.startsWith(x)), ty = names.find((n) => n.startsWith(y));
    await click(tx); await wait(400);
    await js(`document.querySelector('.rail .lockb').click();await s(1200);const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(2000);`);
    await check(`lock/unlock with ${x} open`);
    await click(ty); await wait(500); await check(`lock/unlock ${x} then ${y}`);
  }
  console.log(`DONE bad=${bad}`);
  app.exit(0);
});
