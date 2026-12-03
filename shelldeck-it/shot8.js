// Screenshots of the Navicat-style SQL UI, and a real drag test on the dividers.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's8d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
const base = { id: '', envId: prod.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
const my = api.saveConnection({ ...base, name: 'mysql-prod', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
const certs = api.importCert('k', userKey);
api.saveConnection({ ...base, name: 'app-01', type: 'ssh', port: ports.ssh, username: 'test', authMethod: 'key', keyId: certs[certs.length - 1].id });

for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

async function seed() {
  const s = (await api.openSession(my.id)).sid;
  for (const q of [
    'DROP TABLE IF EXISTS t_device',
    "CREATE TABLE t_device (id INT PRIMARY KEY AUTO_INCREMENT, device_id VARCHAR(32) NOT NULL COMMENT '设备编号', type VARCHAR(16), area VARCHAR(16) COMMENT '所在区域', status VARCHAR(8) DEFAULT 'ONLINE', ip VARCHAR(15), last_seen DATETIME, remark VARCHAR(64), KEY idx_area_status (area, status)) COMMENT='园区设备'",
    "CREATE OR REPLACE VIEW v_offline AS SELECT device_id, area, last_seen FROM t_device WHERE status = 'OFFLINE'",
  ]) await api.sqlRun(s, q, 'mysql-prod');
  const types = ['CAM', 'GATE', 'NVR', 'CAM', 'CAM'];
  const areas = ['A区', 'B区', 'N区', 'A区', 'C区'];
  const rows = Array.from({ length: 236 }, (_, i) => `('${types[i % 5]}-${areas[i % 5][0]}${i % 4}-${String(100 + i).padStart(3, '0')}','${types[i % 5]}','${areas[i % 5]}','${i % 7 === 0 ? 'OFFLINE' : 'ONLINE'}','10.20.${5 + (i % 3)}.${i % 250}',NOW() - INTERVAL ${i * 13} MINUTE,${i % 9 === 0 ? "'待巡检'" : 'NULL'})`);
  await api.sqlRun(s, `INSERT INTO t_device (device_id,type,area,status,ip,last_seen,remark) VALUES ${rows.join(',')}`, 'mysql-prod');
  api.closeSession(s);
}

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots8'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots8', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
/** Real mouse drag via Chromium input events, so pointer capture runs like for a user. */
async function drag(x0, y0, x1, y1) {
  // DevTools protocol input: Electron's sendInputEvent drops moves while the button is held.
  const dbg = win.webContents.debugger;
  if (!dbg.isAttached()) dbg.attach('1.3');
  const m = (type, x, y, extra = {}) => dbg.sendCommand('Input.dispatchMouseEvent', { type, x, y, button: 'left', ...extra });
  await m('mouseMoved', x0, y0, { button: 'none' });
  await m('mousePressed', x0, y0, { clickCount: 1, buttons: 1 });
  for (let i = 1; i <= 8; i++) { await m('mouseMoved', Math.round(x0 + ((x1 - x0) * i) / 8), Math.round(y0 + ((y1 - y0) * i) / 8), { buttons: 1 }); await wait(30); }
  await m('mouseReleased', x1, y1, { clickCount: 1, buttons: 0 });
  await wait(250);
}
const rect = (sel) => js(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.offsetParent);const r=e.getBoundingClientRect();return {x:r.x,y:r.y,w:r.width,h:r.height};`);

app.whenReady().then(async () => {
  await seed();
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','mysql-prod').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    q('.sq-tree .n','t_device').click();await s(800);
    q('.sq-tree .n','t_device').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(1500);
    const w=document.querySelectorAll('.sq-filt input')[0];w.value="status = 'OFFLINE'";const o=document.querySelectorAll('.sq-filt input')[1];o.value='last_seen DESC';q('.sq-filt .btn','应用').click();await s(1200);`);
  await shot('01-table');
  // Edit two cells and show the commit preview.
  await js(`const rows=[...document.querySelectorAll('.sq-grid tr')];const r=rows[2];const tds=r.querySelectorAll('td');
    tds[5].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(200);let t=tds[5].querySelector('textarea');t.value='ONLINE';t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(200);
    const tds2=[...document.querySelectorAll('.sq-grid tr')][2].querySelectorAll('td');tds2[8].dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(200);t=tds2[8].querySelector('textarea');t.value='已更换电源适配器';t.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(300);
    document.querySelector('.sq-grid').scrollLeft=0;await s(200);`);
  await shot('02-edited');
  await js(`q('.sq-foot .btn','提交').click();await s(900);`);
  await shot('03-commit-preview');
  await js(`q('.dlg .btn','取消').click();await s(300);q('.sq-th .btn','结构').click();await s(300);
    const b=[...document.querySelectorAll('.dlg .btn')].find(x=>x.textContent.includes('放弃'));if(b)b.click();await s(900);`);
  await shot('04-structure');

  // --- drag test: tree divider right by +120px, editor divider in a query tab down by +90px
  await js(`q('.sq-th .btn','数据').click();await s(800);`);
  const tree0 = await rect('.sq-left');
  const h1 = await rect('.sd-split-x');
  await drag(Math.round(h1.x + h1.w / 2), Math.round(h1.y + 300), Math.round(h1.x + h1.w / 2 + 60), Math.round(h1.y + 300));
  const tree1 = await rect('.sq-left');
  await js(`q('.sq-t','查询 1').click();await s(500);`);
  const ed0 = await rect('.sq-edbox');
  const h2 = await rect('.sd-split-y');
  await drag(Math.round(h2.x + 200), Math.round(h2.y + h2.h / 2), Math.round(h2.x + 200), Math.round(h2.y + h2.h / 2 + 90));
  const ed1 = await rect('.sq-edbox');
  const stored = await js(`return {tree: localStorage.getItem('sd.split.sql.tree'), editor: localStorage.getItem('sd.split.sql.editor')};`);
  await shot('05-after-drag');
  // Terminal tab: drag the file panel divider left by 150px.
  await js(`q('.side .h.i2','app-01').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);`);
  const sf0 = await rect('.sftp');
  const h3 = await rect('.tp-row > .sd-split-x');
  // The capture window is small, so the terminal is already at its minimum; drag right to shrink the file panel.
  await drag(Math.round(h3.x + h3.w / 2), Math.round(h3.y + 200), Math.round(h3.x + h3.w / 2 + 100), Math.round(h3.y + 200));
  const sf1 = await rect('.sftp');
  const cols = await js(`return document.querySelector('.term-pane2 .xterm-rows')?.firstElementChild?.textContent?.length ?? 0;`);
  await shot('06-terminal-drag');
  const res = {
    tree: [Math.round(tree0.w), Math.round(tree1.w)], editor: [Math.round(ed0.h), Math.round(ed1.h)], sftp: [Math.round(sf0.w), Math.round(sf1.w)], stored, termCols: cols,
  };
  console.log('DRAG ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
