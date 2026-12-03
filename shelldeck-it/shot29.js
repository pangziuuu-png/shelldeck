// v0.18 host monitor in the real UI: 文件/监控 switch, live tiles + chart, pause when hidden,
// width unchanged by switching, choice remembered for new tabs.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's29-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = s.data.envs.find((e) => e.kind === 'dev');
const c = api.saveConnection({ id: '', envId: dev.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
// Count monitor calls to prove polling pauses when hidden.
let calls = 0;
const orig = api.monitorSample.bind(api);
api.monitorSample = async (sid) => { calls++; return orig(sid); };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots29'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots29', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
// 0.34+: connections open from the project page cards.
const openApp01 = () => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  const pt=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'));
  if(pt){pt.click();}else{[...document.querySelectorAll('.side .grp')].find(r=>r.textContent.includes('liteaiss'))?.click();}await s(500);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('app-01'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();await s(2500);`);
const slotWidth = () => js(`return Math.round(document.querySelector('.pane.on .side-slot')?.getBoundingClientRect().width||0);`);
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  await openApp01();
  res.filesFirst = await js(`return getComputedStyle(document.querySelector('.pane.on .sftp-files')).display!=='none' && getComputedStyle(document.querySelector('.pane.on .mon')).display==='none';`);
  res.widthFiles = await slotWidth();
  res.callsWhileFiles = calls;
  // Switch to 监控.
  await js(`q('.pane.on .side-tabs [role=tab]','监控').click();await s(400);`);
  res.widthMonitor = await slotWidth();
  // Two samples so rates appear (3 s interval).
  await wait(7000);
  res.tiles = await js(`return [...document.querySelectorAll('.pane.on .mon-tile')].map(t=>t.innerText.replace(/\\n/g,' · '));`);
  res.sys = await js(`return document.querySelector('.pane.on .mon-sys')?.innerText.replace(/\\n/g,' | ');`);
  res.alerts = await js(`return [...document.querySelectorAll('.pane.on .mon-al')].map(a=>a.textContent);`);
  res.chartLines = await js(`return document.querySelectorAll('.pane.on .mon-svg polyline').length;`);
  res.chartLabel = await js(`return document.querySelector('.pane.on .mon-svg')?.getAttribute('aria-label');`);
  res.procs = await js(`return [...document.querySelectorAll('.pane.on .mon-tbl')][0] ? [...[...document.querySelectorAll('.pane.on .mon-tbl')][0].querySelectorAll('tbody tr')].map(r=>r.children[1].textContent) : [];`);
  res.live = await js(`return document.querySelector('.pane.on .mon-live')?.textContent;`);
  await shot('01-monitor');
  // Sort by memory.
  await js(`q('.pane.on .mon-sort span','按内存').click();await s(300);`);
  res.procsByMem = await js(`return [...[...document.querySelectorAll('.pane.on .mon-tbl')][0].querySelectorAll('tbody tr')].map(r=>r.children[1].textContent)[0];`);
  // Terminal still works while monitoring.
  await js(`document.querySelector('.pane.on .xterm-helper-textarea')?.focus();`);
  for (const ch of 'pwd') { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(30); }
  win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Return' }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
  await wait(800);
  res.termWorks = await js(`return document.querySelector('.pane.on .xterm-rows')?.innerText.includes('/home/test');`);
  // Pause when the tab is hidden: switch to the project page, count calls over 7 s.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title.startsWith('主页')).click();await s(300);`);
  const c0 = calls; await wait(7000);
  res.callsWhileHidden = calls - c0;
  // Back to the tab: resumes.
  await js(`[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('app-01')).click();await s(300);`);
  const c1 = calls; await wait(4000);
  res.resumed = calls - c1 > 0;
  // Switching back to 文件 stops polling too.
  await js(`q('.pane.on .side-tabs [role=tab]','文件').click();await s(300);`);
  const c2 = calls; await wait(7000);
  res.callsOnFiles = calls - c2;
  res.widthFilesAgain = await slotWidth();
  // The choice is remembered: a second tab of the same connection opens on 监控.
  await js(`q('.pane.on .side-tabs [role=tab]','监控').click();await s(200);`);
  await openApp01();
  res.newTabOnMonitor = await js(`return getComputedStyle(document.querySelector('.pane.on .mon')).display!=='none';`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
