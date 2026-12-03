// Pop-out stage 2: MySQL and Redis tabs in their own windows (real test servers from servers.js).
// MySQL: run a query in the pop-out, results grid shows there, a grid column drags there, the
// history dialog opens there. Redis: run a command in the pop-out. Both return intact.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 110000);
const out = path.join(__dirname, 'shots55'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's57-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = s.data.envs.find((e) => e.kind === 'dev');
const base = { id: '', envId: env.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
a.saveConnection({ ...base, name: 'shop-mysql', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
a.saveConnection({ ...base, name: 'cache-redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

app.whenReady().then(async () => {
  win = new BrowserWindow({ x: 20, y: 20, width: 1300, height: 800, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.setWindowOpenHandler(({ url, frameName }) => (url === 'about:blank' && /^sd-pop-[\w:.-]{1,120}$/.test(frameName)
    ? { action: 'allow', overrideBrowserWindowOptions: { minWidth: 480, minHeight: 320, backgroundColor: '#0f1115', autoHideMenuBar: true, webPreferences: { contextIsolation: true, sandbox: true } } }
    : { action: 'deny' }));
  const kids = [];
  win.webContents.on('did-create-window', (c) => kids.push(c));
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const Q = 'const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event("input",{bubbles:true}))};';
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{${Q}${c}})()`).catch((e) => 'JSERR ' + e);
  const kjs = (k, c) => k.webContents.executeJavaScript(`(async()=>{${Q}${c}})()`).catch((e) => 'JSERR ' + e);
  const click = (w, x, y) => { w.webContents.sendInputEvent({ type: 'mouseDown', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); w.webContents.sendInputEvent({ type: 'mouseUp', x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1 }); };
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  await js(`q('.side .grp','liteaiss').click();await s(300);q('.side .env-row','开发').click();await s(300);for(const g of ['数据库','缓存']){q('.side .grp.tg',g)?.click();await s(200);}
    q('.side .h.i3','shop-mysql').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);q('.side .h.i3','cache-redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  const tabs = await js(`return [...document.querySelectorAll('.tabs .tab')].map(t=>t.textContent)`);
  ok('MySQL and Redis tabs open', tabs.some((t) => t.includes('shop-mysql')) && tabs.some((t) => t.includes('cache-redis')), tabs);
  const popByMenu = async (name) => { await js(`q('.tabs .tab','${name}').dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:60}));await s(250);q('.ctxmenu .mi','独立窗口').click();await s(2000);`); };

  // ---- MySQL in a pop-out
  await popByMenu('shop-mysql');
  const myWin = kids[0];
  ok('MySQL tab popped out', myWin && !myWin.isDestroyed(), kids.length);
  if (!myWin) { app.exit(0); return; }
  // Write a query in the pop-out's editor and run it with the 执行 button (real click).
  await kjs(myWin, `const e=document.querySelector('.sq-ed');e.focus();setv(e,'SELECT 1 AS n, \\'东门 1 号枪机\\' AS name UNION SELECT 2, \\'O\\'\\'Neil 测试机\\'');await s(200);`);
  const runBtn = await kjs(myWin, `const r=q('button','执行').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2}`);
  click(myWin, runBtn.x, runBtn.y); await wait(2500);
  const grid = await kjs(myWin, `const t=document.querySelector('table.dg');return t?{rows:t.rows.length,cell:t.rows[1]?.cells[2]?.textContent,cols:[...t.rows[0].cells].map(c=>c.textContent.trim())}:null`);
  ok('query runs in the pop-out; result grid (data grid) shows there', grid && grid.rows >= 3 && /东门/.test(grid.cell), grid);
  // Drag a result column wider in the pop-out.
  const h0 = await kjs(myWin, `const t=document.querySelector('table.dg');const th=t.rows[0].cells[1];const rz=th.querySelector('.dg-rz').getBoundingClientRect();return {x:rz.left+rz.width/2,y:rz.top+rz.height/2,w:Math.round(th.getBoundingClientRect().width)}`);
  const send = (type, x, y, extra = {}) => myWin.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
  send('mouseMove', h0.x, h0.y); await wait(50); send('mouseDown', h0.x, h0.y); await wait(50);
  for (let i = 1; i <= 8; i++) { send('mouseMove', h0.x + i * 10, h0.y, { modifiers: ['leftButtonDown'] }); await wait(40); }
  send('mouseUp', h0.x + 80, h0.y); await wait(400);
  const w1 = await kjs(myWin, `return Math.round(document.querySelector('table.dg').rows[0].cells[1].getBoundingClientRect().width)`);
  const stuck = await kjs(myWin, `return document.body.classList.contains('sd-dragging-x')`);
  ok('result column drags wider in the pop-out (+80px), drag ends cleanly', Math.abs(w1 - (h0.w + 80)) <= 2 && !stuck, { before: h0.w, after: w1, stuck });
  // History dialog opens in the pop-out window.
  await kjs(myWin, `q('button','历史')?.click();await s(600);`);
  const dlg = { pop: await kjs(myWin, `return !!document.querySelector('.mask .dlg')`), main: await js(`return !!document.querySelector('.mask .dlg')`) };
  ok('SQL history dialog opens in the pop-out window', dlg.pop && !dlg.main, dlg);
  await kjs(myWin, `document.querySelector('.mask .dlg-head .x')?.click();await s(200);`);
  fs.writeFileSync(path.join(out, 'pop-mysql.png'), (await myWin.webContents.capturePage()).toPNG());

  // ---- Redis in a pop-out
  await popByMenu('cache-redis');
  const rdWin = kids[1];
  ok('Redis tab popped out too', rdWin && !rdWin.isDestroyed(), kids.length);
  if (rdWin) {
    await kjs(rdWin, `const i=document.querySelector('input[placeholder*="Redis 命令"]');i.focus();setv(i,'SET popout:test hello');i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(1200);setv(i,'GET popout:test');i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(1200);`);
    const rOut = await kjs(rdWin, `return document.querySelector('.pane')?.textContent.slice(-1500)`);
    ok('Redis command runs in the pop-out (SET then GET -> hello)', /hello/.test(rOut) && /GET popout:test/.test(rOut), rOut.slice(-300));
    fs.writeFileSync(path.join(out, 'pop-redis.png'), (await rdWin.webContents.capturePage()).toPNG());
    rdWin.close(); await wait(1200);
  }
  // ---- back home: MySQL result + editor text still there
  myWin.close(); await wait(1500);
  const back = await js(`q('.tabs .tab','shop-mysql').click();await s(500);return {sql:document.querySelector('.pane.on .sq-ed')?.value, rows:document.querySelector('.pane.on table.dg')?.rows.length, popped:document.querySelectorAll('.tabs .tab.popped').length}`);
  ok('MySQL tab back in the main window with its SQL and results; nothing popped any more', /东门/.test(back.sql) && back.rows >= 3 && back.popped === 0, back);
  const rBack = await js(`q('.tabs .tab','cache-redis').click();await s(500);return document.querySelector('.pane.on')?.textContent.includes('popout:test')`);
  ok('Redis tab back with its output', rBack === true, rBack);
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
