// v0.17 rail mutual exclusion + project page: one panel at a time, tree only with 项目,
// project page shows 连接/控制台/证书/端口转发 for the selected project or env.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const FIX = path.join(__dirname, '..', 'shelldeck', 'src', 'main', 'tests', 'fixtures', 'certs');
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's28-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
api.saveProject({ name: '某银行项目' });
const env = (p, k) => s.data.envs.find((e) => e.kind === k && s.data.projects.find((x) => x.id === e.projectId).name === p);
const mk = (e, name, type, host, port, extra = {}) => api.saveConnection({ id: '', envId: e.id, name, type, host, port, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, ...extra });
const dev = env('liteaiss', 'dev');
const sshDev = mk(dev, '131-ssh', 'ssh', '172.16.28.131', 22);
mk(dev, '131-mysql', 'mysql', '172.16.28.131', 3306);
mk(dev, '131-redis', 'redis', '172.16.28.131', 6379);
mk(env('liteaiss', 'prod'), 'prod-ssh', 'ssh', '172.16.28.9', 22, { readOnly: true });
mk(env('某银行项目', 'test'), 'bank-redis', 'redis', '10.20.1.5', 6379);
api.consoleSave({ id: '', envId: dev.id, name: 'Nacos', url: 'http://{ip}:8848/nacos', note: 'nacos / nacos' });
api.importCert('ca.pem', fs.readFileSync(path.join(FIX, 'ca.pem'), 'utf8'), undefined, undefined, dev.id);
api.importCert('id_shared', fs.readFileSync(path.join(FIX, 'id_ed25519'), 'utf8'));
api.fwSave({ id: '', name: 'nacos-fw', via: [sshDev.id], targetHost: '127.0.0.1', targetPort: 8848, localPort: 18848, autoStart: false, openBrowser: false });
s.save(); s.lock();
api.openUrl = async () => undefined;
api.dialogs = { openFiles: async () => [], saveFile: async () => null, pickDir: async () => null, pickFiles: async () => [] };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots28'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots28', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const litRail = () => js(`return [...document.querySelectorAll('.rail>.rb.on')].map(x=>x.title.replace(/（.*/,''));`);
const treeVisible = () => js(`const el=document.querySelector('.body>.side');return !!el && getComputedStyle(el).visibility!=='hidden' && el.getBoundingClientRect().width>10;`);
const clickRail = (title) => js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith(${JSON.stringify(title)})).click();await s(500);`);
const subTab = (label) => js(`q('.proj-page .pp-sub span',${JSON.stringify(label)}).click();await s(400);`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  // Starts on the project page with the tree showing.
  res.startRail = await litRail();
  res.startTreeVisible = await treeVisible();
  res.startTab = await js(`return document.querySelector('.tab.on')?.textContent;`);
  // Mutual exclusion: each rail click lights exactly one and hides the tree for non-project panels.
  const seq = {};
  for (const t of ['服务控制台', '证书中心', '命令库', '端口转发', '局域网传输', '历史记录', '主页']) {
    await clickRail(t);
    seq[t] = { lit: await litRail(), tree: await treeVisible() };
  }
  res.exclusive = seq;
  // Back to 项目: tree returns.
  await clickRail('项目');
  res.backToProjects = { lit: await litRail(), tree: await treeVisible() };
  // Clicking the lit 项目 button collapses the tree; clicking again brings it back.
  await clickRail('项目'); res.treeAfterSecondClick = await treeVisible();
  await clickRail('项目'); res.treeAfterThirdClick = await treeVisible();
  // Select the dev env in the tree -> page header and counts follow.
  await js(`[...document.querySelectorAll('.side .grp.i1')].find(x=>x.textContent.includes('开发')).click();await s(600);`);
  res.header = await js(`return document.querySelector('.proj-page .pp-head')?.innerText.replace(/\\n/g,' | ');`);
  res.subCounts = await js(`return [...document.querySelectorAll('.proj-page .pp-sub span')].map(x=>x.textContent);`);
  res.connCards = await js(`return [...document.querySelectorAll('.proj-page .pp-card b')].map(x=>x.textContent);`);
  await shot('01-project-conns');
  // The other three sub-tabs show this env's data.
  await subTab('控制台'); res.consoles = await js(`return [...document.querySelectorAll('.proj-page .pp-card')].map(x=>x.innerText.split('\\n').slice(0,2).join(' '));`);
  await shot('02-project-consoles');
  await subTab('证书'); res.certs = await js(`return [...document.querySelectorAll('.proj-page .pp-tbl')].map(t=>({head:[...t.querySelectorAll('thead th')].map(x=>x.textContent).join('/'),rows:[...t.querySelectorAll('tbody tr')].map(r=>[...r.children].slice(0,3).map(td=>td.textContent).join(' | '))}));`);
  await subTab('端口转发'); res.fw = await js(`return [...document.querySelectorAll('.proj-page .pp-tbl tr')].slice(1).map(r=>r.innerText.replace(/\\t/g,' '));`);
  await shot('03-project-fw');
  // Selecting the project (not an env) aggregates all its envs, and tags each card with its env.
  await js(`[...document.querySelectorAll('.side .grp')].find(x=>x.textContent.includes('liteaiss')).click();await s(600);`);
  await subTab('连接');
  res.projectScope = { header: await js(`return document.querySelector('.proj-page .pp-head b')?.textContent;`), cards: await js(`return [...document.querySelectorAll('.proj-page .pp-card b')].map(x=>x.textContent);`), envTags: await js(`return [...document.querySelectorAll('.proj-page .pp-card .tag')].map(x=>x.textContent);`) };
  // Other project's data is not mixed in.
  res.noBankLeak = !(res.projectScope.cards || []).includes('bank-redis');
  // Opening a connection from a card keeps the tree (a conn tab belongs to a project).
  await js(`q('.proj-page .pp-card .btn.pri','打开').click();await s(900);`);
  res.afterOpenConn = { lit: await litRail(), tree: await treeVisible(), tab: await js(`return document.querySelector('.tab.on')?.textContent;`) };
  await shot('04-after-open');
  // Ctrl+B from another panel jumps back to the tree instead of toggling nothing.
  await clickRail('命令库');
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'B', modifiers: ['control'] });
  win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'B', modifiers: ['control'] });
  await wait(400);
  res.ctrlBFromPanel = { lit: await litRail(), tree: await treeVisible() };
  // Switching rail panels must not pile up tabs: one panel + the opened connection.
  res.tabsAfterAllPanels = await js(`return [...document.querySelectorAll('.tab')].map(t=>t.textContent.replace(/[✕]/g,'').trim());`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
