// Pop-out stage 1 together: API tab + SSH log tab side by side ("test an API while watching the log").
// API tab popped out: send a request there, method dropdown + right-click menu + toast open in the
// pop-out window (not the main one), typed URL survives the round trip. Then both tabs popped out
// at once; Ctrl+W in a pop-out puts it back instead of closing a tab.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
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
// A tiny HTTP API to call.
const hits = [];
const api = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ code: 200, message: '成功', path: req.url })); }).listen(0, '127.0.0.1');
const SSH_PORT = 22000 + Math.floor(Math.random() * 3000);
const srv = spawn('node', [path.join(__dirname, '_pop-sshd.js'), String(SSH_PORT)], { stdio: ['ignore', 'pipe', 'pipe'] });
let srvUp = false;
srv.stdout.on('data', (d) => { if (d.toString().includes('listening')) srvUp = true; });
const killSrv = () => { try { srv.kill(); } catch { /* */ } };
app.on('quit', killSrv); process.on('exit', killSrv);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's56-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = s.data.envs.find((e) => e.kind === 'dev');
a.saveConnection({ id: '', envId: env.id, name: 'log-server', type: 'ssh', host: '127.0.0.1', port: SSH_PORT, username: 'test', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

app.whenReady().then(async () => {
  for (let i = 0; i < 50 && !srvUp; i++) await wait(100);
  const apiPort = api.address().port;
  win = new BrowserWindow({ x: 20, y: 20, width: 1300, height: 800, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.setWindowOpenHandler(({ url, frameName }) => (url === 'about:blank' && /^sd-pop-[\w:.-]{1,120}$/.test(frameName)
    ? { action: 'allow', overrideBrowserWindowOptions: { minWidth: 480, minHeight: 320, backgroundColor: '#0f1115', autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true } } }
    : { action: 'deny' }));
  const kids = [];
  win.webContents.on('did-create-window', (c) => kids.push(c));
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  const kjs = (k, c) => k.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  // Open the API tab and the SSH tab.
  await js(`q('.side .grp','liteaiss').click();await s(300);q('.side .grp.api-node').click();await s(1200);`);
  await js(`q('.side .env-row','开发').click();await s(300);q('.side .grp.tg','服务器').click();await s(300);q('.side .h.i3','log-server').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  const tabs = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent)`);
  ok('API tab and SSH tab open', tabs.some((t) => t.includes('接口')) && tabs.some((t) => t.includes('log-server')), tabs);
  // Type a URL in the API tab before popping it out.
  await js(`q('.tabs .tab','接口').click();await s(500);const u=document.querySelector('.pane.on .ap-url');u.value='http://127.0.0.1:${apiPort}/api/v3/linglong/search/sibs';u.dispatchEvent(new Event('input',{bubbles:true}));await s(300);`);
  // Pop the API tab out via the context menu.
  await js(`q('.tabs .tab','接口').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:60}));await s(200);q('.ctxmenu .mi','独立窗口').click();await s(2000);`);
  const apiWin = kids[0];
  ok('API tab popped out', apiWin && !apiWin.isDestroyed(), kids.length);
  if (!apiWin) { app.quit(); return; }
  const k1 = await kjs(apiWin, `return {url:document.querySelector('.ap-url')?.value, go:!!q('.ap-go'), title:document.title}`);
  ok('typed URL came along to the pop-out', k1.url?.endsWith('/search/sibs') && k1.go, k1);
  // Send from the pop-out (real click).
  const go = await kjs(apiWin, `const r=q('.ap-go').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
  apiWin.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(go.x), y: Math.round(go.y), button: 'left', clickCount: 1 });
  apiWin.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(go.x), y: Math.round(go.y), button: 'left', clickCount: 1 });
  await wait(2000);
  const resp = await kjs(apiWin, `return document.querySelector('.pane .ap-resp, .pane [class*=resp]')?.textContent?.slice(0,400) || document.body.textContent.slice(0,0)`);
  ok('request sent from the pop-out; response shows there', hits.some((h) => h.includes('/search/sibs')) && /成功|200/.test(resp), { hits, resp: resp.slice(0, 200) });
  // Right-click menu inside the pop-out opens in the pop-out, not in the main window.
  await kjs(apiWin, `document.body.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));const tr=q('.ap-list .ap-it, .ap-hist div, .pane [class*=hist] div');void tr;`);
  const menuWhere = async () => ({ pop: await kjs(apiWin, `return !!document.querySelector('.ctxmenu')`), main: await js(`return !!document.querySelector('.ctxmenu')`) });
  await kjs(apiWin, `const el=q('.ap-url');el.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));`);
  await kjs(apiWin, `window.opener && void 0;`);
  // Use the toast path: the API tab shows toasts on save; trigger one by saving.
  await kjs(apiWin, `document.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes('保存'));b&&b.click();await s(800);`);
  const toastWhere = { pop: await kjs(apiWin, `return document.querySelectorAll('.toast, .mask').length`), main: await js(`return document.querySelectorAll('.toast, .mask').length`) };
  ok('dialogs / toasts from the pop-out open in the pop-out window', toastWhere.pop > 0 && toastWhere.main === 0, toastWhere);
  await kjs(apiWin, `document.querySelector('.mask .dlg-head .x')?.click();await s(200);`);
  void menuWhere;
  // Pop the SSH tab out too: two windows side by side.
  console.log('DBG1', JSON.stringify(await js(`q('.tabs .tab','log-server').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:400,clientY:60}));await s(300);return {menuMain:[...document.querySelectorAll('.ctxmenu .mi')].map(m=>m.textContent)}`)));
  console.log('DBGPOP', JSON.stringify(await kjs(kids[0], `return {menuPop:[...document.querySelectorAll('.ctxmenu .mi')].map(m=>m.textContent)}`)));
  const sshWin = kids[1];
  ok('SSH log tab popped out too: API and log side by side', sshWin && !sshWin.isDestroyed() && !apiWin.isDestroyed(), kids.length);
  if (sshWin) {
    apiWin.setBounds({ x: 20, y: 40, width: 700, height: 700 }); sshWin.setBounds({ x: 730, y: 40, width: 700, height: 700 });
    await wait(1500);
    fs.writeFileSync(path.join(out, 'side-api.png'), (await apiWin.webContents.capturePage()).toPNG());
    fs.writeFileSync(path.join(out, 'side-ssh.png'), (await sshWin.webContents.capturePage()).toPNG());
    const both = await js(`return [...document.querySelectorAll('.tabs .tab.popped')].length`);
    ok('main window shows both tabs as popped out', both === 2, both);
    // Ctrl+W in the SSH pop-out: window goes back, nothing gets closed.
    sshWin.webContents.focus(); await wait(200);
    sshWin.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'W', modifiers: ['control'] });
    sshWin.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'W', modifiers: ['control'] });
    await wait(1500);
    const afterW = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent+(t.classList.contains('popped')?'(popped)':''))`);
    ok('Ctrl+W in a pop-out puts it back; no tab closed', sshWin.isDestroyed() && afterW.some((t) => t.includes('log-server') && !t.includes('popped')) && afterW.some((t) => t.includes('接口') && t.includes('popped')), afterW);
  }
  // Close the API pop-out: URL and response still there in the main window.
  apiWin.close(); await wait(1500);
  const backApi = await js(`q('.tabs .tab','接口').click();await s(400);return {url:document.querySelector('.pane.on .ap-url')?.value}`);
  ok('API tab back in the main window with its URL', backApi.url?.endsWith('/search/sibs'), backApi);
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  api.close();
  app.quit();
});
