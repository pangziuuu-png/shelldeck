// Tab pop-out, end to end in the real app with a real SSH session:
// drag the SSH tab out -> it becomes its own window; output keeps streaming, typing works, the
// terminal fits the new window (the server sees the resize); closing that window puts the tab back
// (same session, history kept); closing the tab in the main window closes the pop-out too.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn } = require('child_process');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 110000);
const out = path.join(__dirname, 'shots55'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };

// SSH server in a child process; collect its events.
const sshEv = [];
// node directly (no shell wrapper), so kill() really stops it; a fresh port per run.
const SSH_PORT = 22000 + Math.floor(Math.random() * 3000);
const srv = spawn('node', [path.join(__dirname, '_pop-sshd.js'), String(SSH_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let srvUp = false;
srv.stdout.on('data', (d) => d.toString().split('\n').filter(Boolean).forEach((l) => { try { const e = JSON.parse(l); if (e.ev === 'listening') srvUp = true; sshEv.push(e); } catch { /* */ } }));
srv.stderr.on('data', (d) => console.log('SRV ' + d.toString().slice(0, 200)));
const killSrv = () => { try { srv.kill(); } catch { /* */ } };
app.on('quit', killSrv); process.on('exit', killSrv);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's55-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => {
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w === win) w.webContents.send(ch, ...x);
});
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = s.data.envs.find((e) => e.kind === 'dev');
a.saveConnection({ id: '', envId: env.id, name: 'log-server', type: 'ssh', host: '127.0.0.1', port: SSH_PORT, username: 'test', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

app.whenReady().then(async () => {
  for (let i = 0; i < 50 && !srvUp; i++) await wait(100);
  console.log('STEP srv up', srvUp, SSH_PORT);
  win = new BrowserWindow({ x: 40, y: 40, width: 1200, height: 760, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  // Same window-open policy as main.ts.
  win.webContents.setWindowOpenHandler(({ url, frameName }) => (url === 'about:blank' && /^sd-pop-[\w:.-]{1,120}$/.test(frameName)
    ? { action: 'allow', overrideBrowserWindowOptions: { minWidth: 480, minHeight: 320, backgroundColor: '#0f1115', autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true } } }
    : { action: 'deny' }));
  let child = null;
  win.webContents.on('did-create-window', (c) => { child = c; });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  console.log('STEP loaded');
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  console.log('STEP unlocked');
  // Open the SSH tab via the tree: expand project / env / group, double-click the connection.
  await js(`q('.side .grp','liteaiss').click();await s(300);q('.side .env-row','开发').click();await s(300);q('.side .grp.tg','服务器').click();await s(300);q('.side .h.i3','log-server').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);`);
  const tabs0 = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent)`);
  ok('ssh tab opened', tabs0.some((t) => t.includes('log-server')), tabs0);
  const rowsText = (w) => w.webContents.executeJavaScript(`[...document.querySelectorAll('.xterm-rows > div')].map(d=>d.textContent).join('\\n')`);
  const before = await rowsText(win);
  ok('terminal streaming in main window', /log \d+ INFO/.test(before), before.slice(-200));


  const ctrlF = async (label) => {
    await js(`document.querySelectorAll('.term-pane2.on input[placeholder*="搜索终端"]').forEach(i=>i.closest('div')?.remove());document.querySelector('.term-pane2.on .xterm-helper-textarea').focus();await s(150);`);
    win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
    win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['control'] });
    await wait(500);
    const r = await js(`return {bar: !!document.querySelector('input[placeholder*="搜索终端"]'), focus: document.activeElement?.className, key: localStorage.getItem('sd.settings')?.match(/"search":"[^"]*"/)?.[0]}`);
    console.log('CTRLF', label, JSON.stringify(r));
  };
  await ctrlF('fresh');
  // ---- drag the tab out of the window with real mouse input
  const tb = await js(`const t=q('.tabs .tab','log-server').getBoundingClientRect();return {x:t.left+t.width/2,y:t.top+t.height/2}`);
  const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
  send('mouseMove', tb.x, tb.y); await wait(50); send('mouseDown', tb.x, tb.y); await wait(50);
  for (let i = 1; i <= 12; i++) { send('mouseMove', tb.x + i * 4, tb.y + i * 30, { modifiers: ['leftButtonDown'] }); await wait(30); }
  const ghost = await js(`return document.querySelector('.tab-ghost')?.textContent || ''`);
  ok('drag shows "release to open in a window" hint', ghost.includes('独立窗口'), ghost);
  console.log('STEP mouseUp'); send('mouseUp', tb.x + 48, tb.y + 360); await wait(2500); console.log('STEP after up', !!child);
  ok('pop-out window opened', !!child && !child.isDestroyed(), null);
  if (!child) { console.log('DONE'); app.quit(); return; }
  const cjs = (c) => child.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));${c}})()`).catch((e) => 'JSERR ' + e);
  console.log('STEP st1'); const st1 = await js(`const t=q('.tabs .tab','log-server')||[...document.querySelectorAll('.tabs .tab')].find(x=>x.textContent.includes('log-server'));return {popped:t?.classList.contains('popped'), mainHasPane:!!document.querySelector('.panes .term-pane2, .term-pane2')}`);
  ok('main window: tab still listed, marked as popped out, pane gone', st1.popped && !st1.mainHasPane, st1);
  console.log('STEP cst'); const cst = await cjs(`return {title:document.title, bar:document.querySelector('.pop-bar')?.textContent, pane:!!document.querySelector('.term-pane2'), xterm:!!document.querySelector('.term-pane2 .xterm')}`);
  ok('pop-out window shows the terminal tab with its bar', cst.pane && cst.xterm && cst.bar.includes('log-server') && cst.title.includes('log-server'), cst);
  await wait(1200);
  const inChild = await rowsText(child);
  const histKept = inChild.includes('pop test shell') || /log [1-5] INFO/.test(inChild) || inChild.split('\n').length > 5;
  ok('history moved with the tab and output keeps streaming in the new window', /log \d+ INFO/.test(inChild) && histKept, inChild.slice(-200));
  // Resize the pop-out window: the terminal must fit and the server must get the new size.
  const r0 = sshEv.filter((e) => e.ev === 'resize').length;
  child.setSize(1300, 800); await wait(1200);
  const termSize = await cjs(`const x=document.querySelector('.term-pane2 .xterm-screen').getBoundingClientRect();const box=document.querySelector('.term-pane2 .term-wrap').getBoundingClientRect();return {screenW:Math.round(x.width), boxW:Math.round(box.width)}`);
  const lastResize = sshEv.filter((e) => e.ev === 'resize').slice(-1)[0];
  ok('terminal fits the resized pop-out and the server gets the new size', sshEv.filter((e) => e.ev === 'resize').length > r0 && termSize.screenW > termSize.boxW * 0.85, { termSize, lastResize });
  // Type in the pop-out window with real key events.
  child.focus(); child.webContents.focus(); await cjs(`document.querySelector('.term-pane2 .xterm-helper-textarea')?.focus();`); await wait(200);
  for (const ch of 'size') child.webContents.sendInputEvent({ type: 'char', keyCode: ch });
  child.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); child.webContents.sendInputEvent({ type: 'char', keyCode: '\r' }); child.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await wait(1200);
  const typed = sshEv.filter((e) => e.ev === 'line').map((e) => e.line);
  const afterType = await rowsText(child);
  ok('typing in the pop-out reaches the server; reply shows', typed.includes('size') && /size \d+x\d+/.test(afterType), { typed, tail: afterType.slice(-160) });
  fs.writeFileSync(path.join(out, 'pop-window.png'), (await child.webContents.capturePage()).toPNG());
  fs.writeFileSync(path.join(out, 'pop-main.png'), (await win.webContents.capturePage()).toPNG());

  // ---- close the pop-out window: tab comes back, same session (the "size" reply still there)
  const sessionsBefore = sshEv.filter((e) => e.ev === 'pty').length;
  child.close(); await wait(1500);
  const back = await js(`const t=[...document.querySelectorAll('.tabs .tab')].find(x=>x.textContent.includes('log-server'));return {exists:!!t, on:t?.classList.contains('on'), popped:t?.classList.contains('popped'), pane:!!document.querySelector('.term-pane2.on .xterm')}`);
  ok('closing the pop-out puts the tab back (not closed), active again', back.exists && back.on && !back.popped && back.pane, back);
  const mainText = await rowsText(win);
  await ctrlF('after-roundtrip');
  // The visible rows only show the last screenful (the log keeps scrolling). Use the terminal's
  // own search (Ctrl+F bar) to prove the "size" reply typed in the pop-out is still in the scrollback.
  await js(`document.querySelector('.term-pane2.on .xterm-helper-textarea').focus();await s(100);`);
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'F', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'F', modifiers: ['control'] });
  await wait(400);
  const found = await js(`const i=document.querySelector('.term-pane2.on input[placeholder*="搜索终端"]');if(!i)return 'no-search-bar';i.value='size 1';i.dispatchEvent(new Event('input',{bubbles:true}));await s(400);i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(400);return [...document.querySelectorAll('.term-pane2.on .xterm-rows > div')].map(d=>d.textContent).join('\\n').match(/size \\d+x\\d+/)?.[0] || 'not found'`);
  ok('same session continues in the main window (no reconnect, scrollback with the pop-out output kept)', /log \d+ INFO/.test(mainText) && sshEv.filter((e) => e.ev === 'pty').length === sessionsBefore && /^size \d+x\d+$/.test(found), { pty: sshEv.filter((e) => e.ev === 'pty').length, found });
  fs.writeFileSync(path.join(out, 'back-main.png'), (await win.webContents.capturePage()).toPNG());

  // ---- pop out again via the context menu, then close the tab in the main window: real close
  await js(`q('.tabs .tab','log-server').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:200,clientY:60}));await s(200);q('.ctxmenu .mi','独立窗口').click();await s(2000);`);
  const child2 = child;
  ok('context menu "在独立窗口打开" pops it out again', child2 && !child2.isDestroyed(), null);
  await js(`[...document.querySelectorAll('.tabs .tab')].find(x=>x.textContent.includes('log-server')).querySelector('.x').click();await s(1200);`);
  const gone = await js(`return [...document.querySelectorAll('.tabs .tab')].some(x=>x.textContent.includes('log-server'))`);
  ok('closing the tab in the main window really closes it and its pop-out window', !gone && (!child2 || child2.isDestroyed()), { gone, childAlive: child2 && !child2.isDestroyed() });
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
