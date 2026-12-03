// v0.13 project pack: A exports via the UI, B imports (merge preview with new/same/diff/reuse) via the UI.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const FIX = path.join(__dirname, '..', 'shelldeck', 'src', 'main', 'tests', 'fixtures', 'certs');
app.disableHardwareAcceleration();
const PDIR = fs.mkdtempSync(path.join(os.tmpdir(), 's21p-'));
let PACK = '';
const findPack = () => { const f = fs.readdirSync(PDIR).find((x) => x.endsWith('.sdpack')); return f ? path.join(PDIR, f) : ''; };
const base = (envId, name, x = {}) => ({ id: '', envId, name, type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...x });
const envOf = (s, proj, kind) => s.data.envs.find((e) => e.kind === kind && s.data.projects.find((p) => p.id === e.projectId).name === proj);

// ---- A ----
const sA = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's21a-'))); sA.unlock('demo-master');
const A = new Api(sA, () => {});
A.saveProject({ name: 'ops' }); A.saveProject({ name: 'liteaiss' });
const jump = A.saveConnection(base(envOf(sA, 'ops', 'dev').id, 'bastion', { host: '61.1.1.10', username: 'ops' }), 'jump-pw');
A.importCert('ca.pem', fs.readFileSync(path.join(FIX, 'ca.pem'), 'utf8'), undefined, undefined, envOf(sA, 'liteaiss', 'test').id);
A.importCert('id_zhangsan', fs.readFileSync(path.join(FIX, 'id_ed25519'), 'utf8'));
A.saveConnection(base(envOf(sA, 'liteaiss', 'prod').id, '172.16.28.9', { host: '172.16.28.9', jumpChain: [jump.id], authMethod: 'key', keyId: sA.data.certs[1].id }));
A.saveConnection(base(envOf(sA, 'liteaiss', 'prod').id, 'redis-prod', { type: 'redis', host: '10.20.1.5', port: 6379 }), 'r-pw');
A.saveConnection(base(envOf(sA, 'liteaiss', 'test').id, 'mysql-test', { type: 'mysql', host: '172.16.28.50', port: 3306 }), 'new-pw');
A.saveConnection(base(envOf(sA, 'liteaiss', 'test').id, 'es-test', { type: 'es', host: '172.16.28.70', port: 9200, username: 'elastic', es: { auth: 'basic' }, tls: { enabled: true, verify: 'verify-ca', caId: sA.data.certs[0].id } }), 'es-pw');
A.saveConnection(base(envOf(sA, 'liteaiss', 'dev').id, 'kafka-dev', { type: 'kafka', host: '172.16.28.131', port: 9092, kafka: { sasl: 'none' } }));
sA.save(); sA.lock();

// ---- B: already has liteaiss with some overlap ----
const sB = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's21b-'))); sB.unlock('demo-master');
const B = new Api(sB, () => {});
B.saveProject({ name: 'liteaiss' });
B.saveConnection(base(envOf(sB, 'liteaiss', 'prod').id, 'redis-prod', { type: 'redis', host: '10.20.1.4', port: 6379 }), 'old');
B.saveConnection(base(envOf(sB, 'liteaiss', 'test').id, 'mysql-test', { type: 'mysql', host: '172.16.28.50', port: 3306 }), 'mine');
B.saveConnection(base(envOf(sB, 'liteaiss', 'test').id, 'es-test', { type: 'es', host: '172.16.28.70', port: 9200, username: 'elastic', es: { auth: 'basic' } }), 'es-pw');
B.saveConnection(base(envOf(sB, 'liteaiss', 'dev').id, 'my-bastion', { host: '61.1.1.10', username: 'ops' }));
sB.save(); sB.lock();

let api = A, store = sA;
const dialogs = { openFiles: async () => [], saveFile: async () => null, pickDir: async () => PDIR, openPack: async () => findPack() };
A.dialogs = dialogs; B.dialogs = dialogs;
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
let win;
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots21'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots21', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const login = () => js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  const res = {};
  // ===== A exports =====
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700); await login();
  await js(`const g=[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes('liteaiss'));g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:90}));await s(200);
    [...document.querySelectorAll('.ctxmenu .mi')].find(x=>x.textContent.includes('导出项目')).click();await s(800);`);
  res.exportSummary = await js(`return document.querySelector('.pk-sum')?.textContent;`);
  res.personalWarn = await js(`return document.querySelector('.pk-warn')?.textContent;`);
  await js(`const [p1,p2]=document.querySelectorAll('.mask input[type=password]');for(const p of [p1,p2]){p.value='export-pass-1';p.dispatchEvent(new Event('input'))}`);
  res.defaultDir = await js(`return document.querySelector('.mask .pk-dir')?.textContent;`);
  await js(`q('.mask .btn','更改文件夹').click();await s(400);`);
  res.dirShown = await js(`return document.querySelector('.mask .pk-dir')?.textContent;`);
  await shot('01-export-dialog');
  await js(`q('.mask .btn.pri','导出').click();await s(1500);`);
  PACK = findPack();
  res.exportToast = await js(`return document.querySelector('.mask .pk-ok, .mask .pk-err')?.textContent ?? '';`);
  await js(`q('.mask .btn','关闭').click();await s(300);`);
  res.packExists = fs.existsSync(PACK) && fs.statSync(PACK).size;
  res.packOpaque = fs.existsSync(PACK) && !fs.readFileSync(PACK).toString('latin1').includes('es-pw');

  // ===== B imports (same window, different store) =====
  api = B; store = sB;
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700); await login();
  await js(`q('.side h4 span span','导入').click();await s(200);[...document.querySelectorAll('.ctxmenu .mi')].find(x=>x.textContent.includes('项目包')).click();await s(600);`);
  await js(`const p=document.querySelector('.mask input[type=password]');p.value='wrong-pass!!';q('.mask .btn.pri','打开').click();await s(1500);`);
  res.wrongPassToast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' / ');`);
  await js(`const p=document.querySelector('.mask input[type=password]');p.value='export-pass-1';q('.mask .btn.pri','打开').click();await s(1500);`);
  res.importTab = await js(`return document.querySelector('.tab.on')?.textContent;`);
  res.rows = await js(`return [...document.querySelectorAll('.pk-imp tbody tr, .pk-imp table tr')].slice(1).map(r=>[...r.children].slice(2,7).map(td=>td.textContent.trim()).join(' | '));`);
  res.target = await js(`return document.querySelector('.pk-imp .pk-head select').selectedOptions[0].textContent;`);
  // Choose overwrite for redis-prod.
  await js(`const tr=[...document.querySelectorAll('.pk-imp tr')].find(r=>r.textContent.includes('redis-prod'));const sel=tr.querySelector('select.pk-sel');sel.value='pack';sel.dispatchEvent(new Event('change'));await s(200);`);
  res.button = await js(`return document.querySelector('.pk-imp .pk-foot .btn.pri').textContent;`);
  await shot('02-import-preview');
  await js(`document.querySelector('.pk-imp .pk-foot .btn.pri').click();await s(1200);`);
  res.importToast = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).join(' / ');`);
  await shot('03-imported');
  // Verify B's data.
  const d = sB.data;
  const byName = (n) => d.connections.find((c) => c.name === n);
  res.check = {
    redisHost: byName('redis-prod').host, redisPw: sB.getSecret('passwords', byName('redis-prod').id),
    mysqlPw: sB.getSecret('passwords', byName('mysql-test').id),
    newConn: !!byName('172.16.28.9') && !!byName('kafka-dev'),
    jumpReused: byName('172.16.28.9')?.jumpChain[0] === byName('my-bastion').id && !byName('bastion'),
    // B kept their own es-test (no TLS) by default, so it stays without a CA.
    esKeptMine: !byName('es-test').tls?.enabled,
    caImported: d.certs.some((c) => c.name === 'ca.pem'),
    projects: d.projects.map((p) => p.name),
  };
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  app.quit();
});
app.on('window-all-closed', () => app.quit());
