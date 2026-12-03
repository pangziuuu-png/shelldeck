// v9: data-grid borders + resizable columns (persisted), and delete confirmations.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's14d-'));
const store = new Store(dir);
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
const base = { id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
const my = api.saveConnection({ ...base, name: 'mysql', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
const rd = api.saveConnection({ ...base, name: 'redis', type: 'redis', port: ports.redis, redis: { mode: 'standalone', db: 0 } }, 'redispw');
store.save();

for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots14'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots14', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function drag(x0, y0, x1) {
  const dbg = win.webContents.debugger; if (!dbg.isAttached()) dbg.attach('1.3');
  const m = (type, x, extra = {}) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y: y0, button: 'left', ...extra });
  await m('mouseMoved', x0, { button: 'none' }); await m('mousePressed', x0, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 6; i++) { await m('mouseMoved', Math.round(x0 + (x1 - x0) * i / 6), { buttons: 1 }); await wait(25); }
  await m('mouseReleased', x1, { clickCount: 1, buttons: 0 }); await wait(200);
}

app.whenReady().then(async () => {
  const s = (await api.openSession(my.id)).sid;
  await api.sqlRun(s, 'DROP TABLE IF EXISTS t_dev2', 'mysql');
  await api.sqlRun(s, "CREATE TABLE t_dev2 (id INT PRIMARY KEY AUTO_INCREMENT, device_id VARCHAR(32), type VARCHAR(16), area VARCHAR(16), status VARCHAR(8), last_seen DATETIME, remark VARCHAR(200))", 'mysql');
  const rows = Array.from({ length: 30 }, (_, i) => `('CAM-A${i % 4}-${100 + i}','CAM','A区','OFFLINE',NOW() - INTERVAL ${i} HOUR,${i % 5 === 0 ? "'北门闸机，2026-11-20 已更换读卡器，等待厂家回访确认参数'" : 'NULL'})`).join(',');
  await api.sqlRun(s, `INSERT INTO t_dev2 (device_id,type,area,status,last_seen,remark) VALUES ${rows}`, 'mysql');
  const r2 = (await api.openSession(rd.id)).sid;
  await api.redisCreate(r2, 'user:U00009', 'hash', [['user_id', 'U00009'], ['name', '韩艳'], ['email', 'u00009@example.com'], ['phone', '13819875754'], ['level', 'bronze'], ['points', '25653'], ['city', '襄阳市'], ['created_at', '2026-03-21T16:52:46+08:00']], 604800, 'replace', 'redis');
  api.closeAll();
  store.lock();
  const res = {};
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('CONSOLE ' + msg); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','mysql').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.sq-tree .n','shop').click();await s(800);q('.sq-tree .n','t_dev2').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(1800);`);
  // Grid applied?
  res.grid = await js(`const t=document.querySelector('.sq-grid table');const th=t.querySelectorAll('th')[2];const cs=getComputedStyle(t.querySelector('td'));
    return {isDg:t.classList.contains('dg'),hasRz:!!t.querySelector('.dg-rz'),borderR:cs.borderRightWidth,layout:getComputedStyle(t).tableLayout};`);
  await shot('g1-grid');
  // Resize column 3 (device_id) by dragging its edge +120px, then check it persisted after reopening the table.
  const rz = await js(`const th=document.querySelector('.sq-grid table').querySelectorAll('th')[2];const rzEl=th.querySelector('.dg-rz');const r=rzEl.getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),w:Math.round(th.getBoundingClientRect().width)};`);
  await drag(rz.x, rz.y, rz.x + 120);
  res.resized = await js(`return Math.round(document.querySelector('.sq-grid table').querySelectorAll('th')[2].getBoundingClientRect().width)`);
  await shot('g2-resized');
  // Close and reopen the table; width should restore.
  res.persist = await js(`[...document.querySelectorAll('.sq-t .x')].pop().click();await s(300);
    q('.sq-tree .n','t_dev2').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(1500);
    return Math.round(document.querySelector('.sq-grid table').querySelectorAll('th')[2].getBoundingClientRect().width);`);
  // Redis grid + delete confirm.
  res.redis = await js(`q('.side .h.i2','redis').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.kl .k','user:U00009').click();await s(1000);
    const dg=!!document.querySelector('.dbody table.dg');
    q('.det .rp-top .btn.dan','删除').click();await s(500);
    const dlg=document.querySelector('.mask .dlg');const txt=dlg?dlg.textContent:'';return {dg,hasConfirm:!!dlg,mentions:txt.includes('user:U00009')&&txt.includes('hash')};`);
  await shot('g3-redis-confirm');
  await js(`q('.mask .btn','取消').click();`).catch(()=>{});
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
