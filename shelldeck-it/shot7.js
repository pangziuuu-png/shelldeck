// Screenshots for the MySQL and PostgreSQL tabs against the local test databases.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's7d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区' });
const prod = store.data.envs.find((e) => e.kind === 'prod');
const base = { id: '', envId: prod.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 };
const my = api.saveConnection({ ...base, name: 'mysql-prod', type: 'mysql', port: ports.mysql.port, username: ports.mysql.user, database: 'shop' }, '');
const pg = api.saveConnection({ ...base, name: 'pg-prod', type: 'pg', port: ports.pg, username: 'postgres', database: 'postgres' }, 'pg');

for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

async function seed() {
  // Realistic demo tables. Runs through the app's own API with confirmation where needed.
  const s1 = (await api.openSession(my.id)).sid;
  const myStmts = [
    'CREATE TABLE IF NOT EXISTS t_device (id INT PRIMARY KEY AUTO_INCREMENT, device_id VARCHAR(32), type VARCHAR(16), area VARCHAR(16), status VARCHAR(8), last_seen DATETIME)',
    'CREATE TABLE IF NOT EXISTS t_alarm_log (id BIGINT PRIMARY KEY AUTO_INCREMENT, device_id VARCHAR(32), level VARCHAR(8), msg VARCHAR(128), created_at DATETIME)',
    'CREATE TABLE IF NOT EXISTS t_user (id INT PRIMARY KEY AUTO_INCREMENT, name VARCHAR(32), dept VARCHAR(32))',
    'DELETE FROM t_device', 'DELETE FROM t_alarm_log',
  ];
  for (const q of myStmts) await api.sqlRun(s1, q, 'mysql-prod');
  const types = ['CAM', 'GATE', 'NVR', 'CAM', 'CAM'];
  const areas = ['A区', 'B区', 'N区', 'A区', 'C区'];
  const rows = Array.from({ length: 40 }, (_, i) => `('${types[i % 5]}-${areas[i % 5][0]}${i % 4}-${String(100 + i).padStart(3, '0')}','${types[i % 5]}','${areas[i % 5]}','${i % 7 === 0 ? 'OFFLINE' : 'ONLINE'}',NOW() - INTERVAL ${i * 13} MINUTE)`);
  await api.sqlRun(s1, `INSERT INTO t_device (device_id,type,area,status,last_seen) VALUES ${rows.join(',')}`);
  api.closeSession(s1);

  const s2 = (await api.openSession(pg.id)).sid;
  // PGlite shares one backend session across clients; undo a READ ONLY left by earlier read-only tests.
  for (const q of [
    'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE',
    'CREATE TABLE IF NOT EXISTS t_access_log (id serial primary key, card_no text, gate text, direction text, passed boolean, at timestamptz default now())',
    'CREATE TABLE IF NOT EXISTS t_visitor (id serial primary key, name text, phone text, host text, visit_date date)',
    'CREATE INDEX IF NOT EXISTS idx_access_at ON t_access_log(at)',
    'DELETE FROM t_access_log',
  ]) await api.sqlRun(s2, q, 'pg-prod');
  const gates = ['北门闸机-1', '北门闸机-2', '东门闸机-1', '地库入口'];
  const v = Array.from({ length: 30 }, (_, i) => `('C${String(880120 + i * 7)}', '${gates[i % 4]}', '${i % 2 ? '出' : '进'}', ${i % 9 !== 0}, now() - interval '${i * 4} minutes')`);
  await api.sqlRun(s2, `INSERT INTO t_access_log (card_no, gate, direction, passed, at) VALUES ${v.join(',')}`);
  api.closeSession(s2);
}

async function shot(name) {
  await win.webContents.capturePage();
  await new Promise((r) => setTimeout(r, 300));
  fs.mkdirSync(path.join(__dirname, 'shots7'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots7', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// Base64 so SQL quotes/newlines can't break the injected script.
const setSql = (sql) => `const ed=[...document.querySelectorAll('.sql-pane')].find(p=>p.offsetParent).querySelector('textarea');ed.value=new TextDecoder().decode(Uint8Array.from(atob('${Buffer.from(sql, 'utf8').toString('base64')}'),c=>c.charCodeAt(0)));ed.focus();`;

app.whenReady().then(async () => {
  await seed();
  api.closeAll();
  store.save(); store.lock();
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','mysql-prod').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    ${setSql("SELECT area AS 区域, type AS 类型, COUNT(*) AS 设备数,\n       SUM(status = 'OFFLINE') AS 离线数,\n       MAX(last_seen) AS 最后上报\nFROM t_device\nGROUP BY area, type\nORDER BY 离线数 DESC, 设备数 DESC;")}
    [...document.querySelectorAll('.sql-pane')].find(p=>p.offsetParent).querySelector('.btn.pri').click();await s(1500);`);
  await shot('01-mysql');
  await js(`${setSql("DELETE FROM t_alarm_log;")}[...document.querySelectorAll('.sql-pane')].find(p=>p.offsetParent).querySelector('.btn.pri').click();await s(1000);`);
  await shot('02-mysql-danger');
  await js(`q('.dlg .btn','取消').click();await s(300);
    q('.side .h.i2','pg-prod').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(2500);
    ${setSql("SELECT gate AS 闸机, direction AS 方向,\n       count(*) AS 通行次数,\n       count(*) FILTER (WHERE NOT passed) AS 被拒次数,\n       max(at) AS 最近通行\nFROM t_access_log\nWHERE at > now() - interval '2 hours'\nGROUP BY gate, direction\nORDER BY 通行次数 DESC;")}
    const pane=[...document.querySelectorAll('.sql-pane')].find(p=>p.offsetParent);pane.querySelector('.btn.pri').click();await s(1500);`);
  await shot('03-pg');
  await js(`const pane=[...document.querySelectorAll('.sql-pane')].find(p=>p.offsetParent);q('.sql-pane .btn','执行计划');[...pane.querySelectorAll('.btn')].find(b=>b.textContent.includes('执行计划')).click();await s(1500);`);
  await shot('04-pg-explain');
  console.log('DONE');
  api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
