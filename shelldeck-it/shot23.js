// v0.14 LAN transfer through the real UI: B (receiver) and A (sender) are two windows with separate
// stores and Api instances, talking over a real TCP socket on 127.0.0.1.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { createHash, randomBytes } = require('crypto');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
app.commandLine.appendSwitch('disable-site-isolation-trials');

const PORT = 47900 + Math.floor(Math.random() * 90);
const SRC = fs.mkdtempSync(path.join(os.tmpdir(), 's23src-'));
const RECV = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 's23dst-')), '收到的文件');
const EXP = fs.mkdtempSync(path.join(os.tmpdir(), 's23exp-'));
fs.mkdirSync(path.join(SRC, 'certs-uat', 'kafka'), { recursive: true });
fs.writeFileSync(path.join(SRC, 'certs-uat', 'ca.pem'), 'CA');
fs.writeFileSync(path.join(SRC, 'certs-uat', 'kafka', 'client.crt'), 'CRT');
const BIG = path.join(SRC, 'deploy-v2.3.tar.gz');
fs.writeFileSync(BIG, randomBytes(40 * 1024 * 1024)); // 40 MB, enough to see progress
const sha = (f) => createHash('sha256').update(fs.readFileSync(f)).digest('hex');

function mkApi(tag) {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), `s23${tag}-`))); s.unlock('demo-master');
  const api = new Api(s, (ch, ...a) => wins[tag] && !wins[tag].isDestroyed() && wins[tag].webContents.send(ch, ...a));
  return { s, api };
}
const A = mkApi('A'), B = mkApi('B');
A.api.saveProject({ name: 'liteaiss' });
A.api.saveConnection({ id: '', envId: A.s.data.envs[0].id, name: 'app-01', type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'pw');
B.s.data.lanSaveDir = RECV; B.s.data.lanPort = PORT;
A.s.save(); B.s.save(); A.s.lock(); B.s.lock();
// Native dialogs are stubbed; paths chosen by "the user".
let pickQueue = [];
const shown = [];
for (const x of [A, B]) x.api.dialogs = {
  openFiles: async () => [], saveFile: async () => null, openPack: async () => null,
  pickDir: async (title) => (/导出/.test(title) ? EXP : pickQueue.shift() ?? null),
  pickFiles: async () => [pickQueue.shift()].filter(Boolean),
  showItem: (f) => shown.push(f),
};

const wins = {};
// Route each window's IPC to its own Api by sender id.
const apiOf = new Map();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (e, ...a) => { const api = apiOf.get(e.sender.id); try { return { ok: true, value: await api[m](...a) }; } catch (err) { return { ok: false, error: err.message }; } });
}
for (const c of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(c, () => null);

const js = (w, code) => wins[w].webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));${code}})()`).catch((e) => { console.log(`JSERR[${w}] ` + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function shot(w, name) { fs.mkdirSync(path.join(__dirname, 'shots23'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots23', name + '.png'), (await wins[w].webContents.capturePage()).toPNG()); }
const setVal = (sel, v) => `{const el=${sel};el.value=${JSON.stringify(v)};el.dispatchEvent(new Event('input'))}`;
async function open(tag, x, y) {
  const w = new BrowserWindow({ width: 1400, height: 880, x, y, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  wins[tag] = w;
  apiOf.set(w.webContents.id, (tag === 'A' ? A : B).api);
  await w.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  await js(tag, `localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);`);
}

app.whenReady().then(async () => {
  const res = {};
  await open('B', 0, 0);
  await open('A', 60, 40);
  // ---- B opens the page and starts receiving ----
  await js('B', `[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='局域网传输').click();await s(500);`);
  res.railHasLan = await js('B', `return !!document.querySelector('.lan-panel');`);
  res.portPrefill = await js('B', `return document.querySelector('.lan-panel input.in.mono').value;`);
  await js('B', `q('.lan-panel .btn.pri','开启接收').click();await s(600);`);
  res.recvRunning = await js('B', `return !!document.querySelector('.lan-on');`);
  const code1 = await js('B', `return document.querySelector('.lan-code')?.textContent;`);
  res.codeLooksRight = /^\d{6}$/.test(code1);
  await shot('B', '01-recv-on');

  // ---- A: wrong code first ----
  await js('A', `[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='局域网传输').click();await s(500);`);
  const fill = (code) => js('A', `const [ip,port,code]=[...document.querySelectorAll('.lan-col')[1].querySelectorAll('input')];${setVal('ip', '127.0.0.1')}${setVal('port', String(PORT))}${setVal('code', code)}`);
  pickQueue = [path.join(SRC, 'certs-uat')];
  await js('A', `q('.lan-col .lan-link','选择文件夹').click();await s(400);`);
  pickQueue = [BIG];
  await js('A', `q('.lan-col .lan-link','选择文件…').click();await s(400);`);
  res.sendButton = await js('A', `return [...document.querySelectorAll('.lan-col')[1].querySelectorAll('.btn.pri')].pop().textContent;`);
  await fill(code1 === '000000' ? '111111' : '000000');
  await js('A', `[...document.querySelectorAll('.lan-col')[1].querySelectorAll('.btn.pri')].pop().click();await s(2500);`);
  res.wrongCodeMsg = await js('A', `return document.querySelector('.lan-msg.err')?.textContent;`);
  res.bSawWrong = await js('B', `return document.querySelector('.lan-msg.err')?.textContent;`);

  // ---- A: right code; B sees the offer, screenshot, accept; watch progress ----
  await fill(code1);
  js('A', `[...document.querySelectorAll('.lan-col')[1].querySelectorAll('.btn.pri')].pop().click();`);
  await wait(1500);
  res.aWaiting = await js('A', `return document.querySelector('.lan-msg')?.textContent;`);
  res.offer = await js('B', `return document.querySelector('.lan-req')?.innerText;`);
  res.codeRotated = (await js('B', `return document.querySelector('.lan-code')?.textContent;`)) !== code1;
  await shot('B', '02-offer');
  await js('B', `q('.lan-req .btn.pri','接收').click();`);
  await wait(250);
  res.progressSeen = await js('A', `return document.querySelector('.lan-prog') ? document.querySelector('.lan-col:last-child .lan-card')?.innerText : null;`);
  await shot('A', '03-sending');
  for (let i = 0; i < 40 && !(await js('A', `return !!document.querySelector('.lan-msg.ok');`)); i++) await wait(250);
  res.aDone = await js('A', `return document.querySelector('.lan-msg.ok')?.textContent;`);
  await wait(600);
  res.bHistory = await js('B', `return document.querySelector('.lan-hist')?.innerText;`);
  await shot('B', '04-received');
  res.files = {
    ca: fs.readFileSync(path.join(RECV, 'certs-uat', 'ca.pem'), 'utf8') === 'CA',
    nested: fs.readFileSync(path.join(RECV, 'certs-uat', 'kafka', 'client.crt'), 'utf8') === 'CRT',
    bigSame: sha(path.join(RECV, 'deploy-v2.3.tar.gz')) === sha(BIG),
    noPart: !fs.readdirSync(RECV).some((f) => f.endsWith('.part')),
  };

  // ---- B rejects the next one ----
  const code2 = await js('B', `return document.querySelector('.lan-code')?.textContent;`);
  pickQueue = [path.join(SRC, 'certs-uat', 'ca.pem')];
  await js('A', `q('.lan-col .lan-link','选择文件…').click();await s(300);`);
  await fill(code2);
  js('A', `[...document.querySelectorAll('.lan-col')[1].querySelectorAll('.btn.pri')].pop().click();`);
  await wait(1500);
  await js('B', `q('.lan-req .btn','拒绝').click();await s(1000);`);
  res.rejectMsg = await js('A', `return document.querySelector('.lan-msg.err')?.textContent;`);

  // ---- export dialog: export and send straight to B ----
  const code3 = await js('B', `return document.querySelector('.lan-code')?.textContent;`);
  await js('A', `const g=document.querySelector('.side .grp');g.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:120,clientY:90}));await s(200);[...document.querySelectorAll('.ctxmenu .mi')].find(x=>x.textContent.includes('导出项目')).click();await s(800);`);
  await js('A', `const [p1,p2]=document.querySelectorAll('.mask input[type=password]');for(const p of [p1,p2]){p.value='export-pass-1';p.dispatchEvent(new Event('input'))}
    const [ip,port,code]=[...document.querySelectorAll('.mask .lan-row3 input')];${setVal('ip', '127.0.0.1')}${setVal('port', String(PORT))}${setVal('code', code3)}`);
  // Point the export at the temp folder, never the real Desktop.
  await js('A', `q('.mask .btn','更改文件夹').click();await s(400);`);
  res.exportDir = await js('A', `return document.querySelector('.mask .pk-dir')?.textContent;`);
  js('A', `q('.mask .btn.pri','导出').click();`);
  await wait(1500);
  res.bPackOffer = await js('B', `return document.querySelector('.lan-req')?.innerText;`);
  await js('B', `q('.lan-req .btn.pri','接收').click();await s(1500);`);
  res.exportSendResult = await js('A', `return document.querySelector('.mask .pk-ok')?.innerText;`);
  await shot('A', '05-export-and-send');
  res.packArrived = fs.readdirSync(RECV).filter((f) => f.endsWith('.sdpack'));

  // ---- stop + lock behaviour ----
  await js('B', `q('.lan-panel .btn.dan','停止接收').click();await s(400);`);
  res.stoppedUi = await js('B', `return !document.querySelector('.lan-on') && !!q('.lan-panel .btn.pri','开启接收');`);
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  A.api.closeAll(); B.api.closeAll();
  app.quit();
});
app.on('window-all-closed', () => app.quit());
