// v0.15 web consoles through the real UI: add from a template to all envs, edit a template port
// (remembered), delete a template, open (URL built from the env SSH), probe, change SSH IP -> URL follows.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's25-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const ssh = (envId, name, host) => api.saveConnection({ id: '', envId, name, type: 'ssh', host, port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
ssh(env('prod').id, '172.16.28.9', '172.16.28.9');
const testSsh = ssh(env('test').id, '172.16.28.131', '127.0.0.1'); // test env: loopback so probing has something real to hit
s.save(); s.lock();
const opened = [];
api.openUrl = async (u) => { opened.push(u); };
api.dialogs = { openFiles: async () => [], saveFile: async () => null };
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);
// A real listener on 127.0.0.1:18848 so the test-env Nacos probes as reachable.
const nacos = net.createServer((c) => c.end()); nacos.listen(18848, '127.0.0.1');
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots25'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots25', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input'));el.dispatchEvent(new Event('change'));};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  console.log('STEP 1');
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  console.log('STEP 2');
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
  console.log('STEP 3');
  const res = {};
  console.log('STEP 4');
  // Open the page from the rail, pick the test env.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='服务控制台').click();await s(600);`);
  console.log('STEP 5');
  await js(`[...document.querySelectorAll('.console-center .tn.l1')].find(x=>x.textContent.includes('测试')).click();await s(300);`);
  console.log('STEP 6');
  res.head = await js(`return document.querySelector('.console-center .ct-head')?.innerText;`);
  console.log('STEP 7');
  // Add Nacos from the template, change the port to 18848 (should be remembered), add to all envs.
  await js(`q('.console-center .btn.pri','添加服务').click();await s(500);`);
  console.log('STEP 8');
  res.templateCount = await js(`return document.querySelectorAll('.mask .cs-tp').length;`);
  console.log('STEP 9');
  await js(`q('.mask .cs-tp','Nacos').click();await s(150);`);
  console.log('STEP 10');
  res.filledUrl = await js(`return document.querySelector('.mask .cs-form input.mono').value;`);
  console.log('STEP 11');
  await js(`const u=document.querySelector('.mask .cs-form input.mono');setv(u,u.value.replace('8848','18848'));await s(150);`);
  console.log('STEP 12');
  res.portHint = await js(`return [...document.querySelectorAll('.mask .d')].find(x=>x.textContent.includes('模板也会改成'))?.textContent;`);
  console.log('STEP 13');
  await js(`const n=[...document.querySelectorAll('.mask .cs-form input')].find(i=>i.placeholder&&i.placeholder.includes('测试账号'));setv(n,'nacos / nacos');await s(150);`);
  console.log('STEP 14');
  res.preview = await js(`return document.querySelector('.mask .cs-prev')?.innerText;`);
  console.log('STEP 15');
  await shot('01-add-dialog');
  console.log('STEP 16');
  await js(`q('.mask .btn.pri','添加').click();await s(800);`);
  console.log('STEP 17');
  res.perEnv = s.data.consoles.map((c) => `${s.data.envs.find((e) => e.id === c.envId).name}:${c.url}`);
  console.log('STEP 18');
  res.templateRemembered = s.data.consoleTemplates?.find((t) => t.key === 'nacos')?.port;
  console.log('STEP 19');
  // Sidebar shows the console under each env with SSH; clicking opens the resolved URL.
  res.sideItems = await js(`return [...document.querySelectorAll('.side .h.sv')].map(x=>x.textContent.replace('✎','').trim());`);
  console.log('STEP 20');
  await js(`[...document.querySelectorAll('.side .h.sv')][0].click();await s(400);`);
  console.log('STEP 21');
  res.openedFromSide = opened.slice(-1)[0];
  console.log('STEP 22');
  // Card + probe on the test env (reachable via the loopback listener).
  await js(`q('.console-center .btn','检测可用性').click();await s(1500);`);
  console.log('STEP 23');
  res.probeChip = await js(`return document.querySelector('.console-center .cs-card .chip.ok, .console-center .cs-card .chip.bad')?.textContent;`);
  console.log('STEP 24');
  await shot('02-cards');
  console.log('STEP 25');
  await js(`q('.console-center .cs-card .btn.pri','打开').click();await s(400);`);
  console.log('STEP 26');
  res.openedFromCard = opened.slice(-1)[0];
  console.log('STEP 27');
  // Template manager: delete SkyWalking; a second Nacos add would start from 18848.
  await js(`q('.console-center .btn','管理模板').click();await s(500);`);
  console.log('STEP 28');
  res.mgrRows = await js(`return document.querySelectorAll('.mask .cs-tm tr').length-1;`);
  console.log('STEP 29');
  await js(`const tr=[...document.querySelectorAll('.mask .cs-tm tr')].find(r=>[...r.querySelectorAll('input')].some(i=>i.value==='SkyWalking'));tr.querySelector('.icon-btn').click();await s(400);`);
  console.log('STEP 30');
  res.mgrRowsAfterDelete = await js(`return document.querySelectorAll('.mask .cs-tm tr').length-1;`);
  console.log('STEP 31');
  // Edit a port directly in the manager.
  await js(`const tr=[...document.querySelectorAll('.mask .cs-tm tr')].find(r=>[...r.querySelectorAll('input')].some(i=>i.value==='PowerJob'));const p=tr.querySelectorAll('input')[1];setv(p,'17700');await s(400);`);
  console.log('STEP 32');
  await shot('03-template-manager');
  console.log('STEP 33');
  await js(`q('.mask .btn.pri','完成').click();await s(400);`);
  console.log('STEP 34');
  res.tplAfter = { skywalking: !!s.data.consoleTemplates.find((t) => t.key === 'skywalking'), powerjob: s.data.consoleTemplates.find((t) => t.key === 'powerjob').port };
  console.log('STEP 35');
  await js(`q('.console-center .btn.pri','添加服务').click();await s(500);`);
  console.log('STEP 36');
  res.addDialogTemplates = await js(`return [...document.querySelectorAll('.mask .cs-tp')].map(x=>x.textContent).filter(t=>/Nacos|PowerJob|SkyWalking/.test(t));`);
  console.log('STEP 37');
  await js(`q('.mask .btn','取消').click();await s(300);`);
  console.log('STEP 38');
  // New site: change the test SSH host once; the console URL follows.
  const c = s.data.connections.find((x) => x.id === testSsh.id);
  console.log('STEP 39');
  api.saveConnection({ ...c, host: '10.20.1.5' });
  console.log('STEP 40');
  await js(`await window.sd.call('data');`);
  console.log('STEP 41');
  await js(`document.querySelector('.rail .side-toggle');`);
  console.log('STEP 42');
  // Trigger the app's own reload path (what happens after editing a connection in the UI).
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='主页').click();await s(200);[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='服务控制台').click();await s(200);`);
  console.log('STEP 43');
  const r = await api.consoleOpen(s.data.consoles.find((x) => x.envId === env('test').id).id);
  console.log('STEP 44');
  res.afterIpChange = r.url;
  console.log('STEP 45');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  nacos.close(); api.closeAll(); app.quit();
  console.log('STEP 46');
});
app.on('window-all-closed', () => app.quit());
