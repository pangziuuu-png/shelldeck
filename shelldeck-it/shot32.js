// v0.19.1 API client (redesign) in the real UI: layout, KV grid not hijacked by the data-grid helper,
// typing keeps focus, extraction (login -> {token} -> next request), via SSH, curl paste,
// prod confirmation, saved/history segments, JSON folding.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
let webPort = 0;
const seen = [];
const web = http.createServer((req, res) => {
  let body = ''; req.on('data', (d) => (body += d));
  req.on('end', () => {
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, tenant: req.headers['x-tenant-id'], body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url.startsWith('/login')) return res.end(JSON.stringify({ code: 0, data: { token: 'eyJ-from-login-123' } }));
    if (!req.headers.authorization) { res.statusCode = 401; return res.end(JSON.stringify({ code: 401, msg: 'no token' })); }
    res.end(JSON.stringify({ resultCode: 0, traceId: 'ac101c36179558897189694094F9GOrp', data: { pageInfo: { pageNo: 1, pageSize: 20, totalNum: 2 }, list: [{ name: '11', authType: 1, tokenBegin: '2026-10-16', tokenEnd: '2027-02-04', status: 1, createTime: '2026-10-16 10:40:30' }, { name: '22', authType: 2, tokenBegin: '2026-10-18', tokenEnd: '2027-03-01', status: 0, createTime: '2026-10-18 09:12:00' }] } }));
  });
});
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's32-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
for (const k of ['test', 'prod']) api.saveConnection({ id: '', envId: env(k).id, name: `${k}-ssh`, type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: k === 'prod', confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots32'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots32', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input'));el.dispatchEvent(new Event('change'));};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (k, mods = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods }); await wait(80); };
const typeIn = async (sel, text) => { await js(`const el=document.querySelector(${JSON.stringify(sel)});el.focus();`); for (const ch of text) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(10); } await wait(250); };
const typeChars = async (text) => { for (const ch of text) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(15); } await wait(200); };
app.whenReady().then(async () => {
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  webPort = web.address().port;
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  await js(`q('.side .grp.api-node','接口').click();await s(900);`);
  res.subOrder = await js(`return [...document.querySelectorAll('.ap-subt > span')].map(x=>x.firstChild.textContent);`);
  // --- Header name autocomplete
  await js(`q('.ap-subt span','Headers').click();await s(200);`);
  await js(`document.querySelector('.ap-kv .kvr.ph div:nth-child(2) input').focus();`);
  await typeChars('Acc');
  res.hdrSugg = await js(`return [...document.querySelectorAll('.sg .sg-v')].map(x=>x.textContent);`);
  res.hdrFocus = await js(`return document.activeElement?.value;`);
  await shot('01-header-names');
  await key('Down'); await key('Down'); await key('Down');
  await key('Enter');
  res.hdrPicked = await js(`return document.activeElement?.value;`);
  res.sgClosed = await js(`return !document.querySelector('.sg');`);
  // Content-Type -> value suggestions
  await js(`document.querySelector('.ap-kv .kvr.ph div:nth-child(2) input').focus();`);
  await typeChars('content-t');
  res.ctSugg = await js(`return [...document.querySelectorAll('.sg .sg-v')].map(x=>x.textContent);`);
  await key('Tab');
  res.ctPicked = await js(`return document.activeElement?.value;`);
  await js(`const r=[...document.querySelectorAll('.ap-kv .kvr:not(.ph)')].pop();r.querySelectorAll('input:not([type=checkbox])')[1].focus();`);
  await typeChars('j');
  res.ctValSugg = await js(`return [...document.querySelectorAll('.sg .sg-v')].map(x=>x.textContent);`);
  await shot('02-header-values');
  await key('Enter');
  res.ctVal = await js(`return document.activeElement?.value;`);
  res.headersCount = await js(`return document.querySelectorAll('.ap-subt > span')[1].textContent;`);
  // Escape closes
  await js(`document.querySelector('.ap-kv .kvr.ph div:nth-child(2) input').focus();`);
  await typeChars('x-');
  res.xSugg = await js(`return document.querySelectorAll('.sg .sg-it').length;`);
  await key('Escape');
  res.escClosed = await js(`return !document.querySelector('.sg');`);
  // --- {var} in URL; Enter picks instead of sending
  const before = seen.length;
  await js(`const u=document.querySelector('.ap-url');u.focus();u.setSelectionRange(u.value.length,u.value.length);`);
  await typeChars('api?t={');
  res.urlVarSugg = await js(`return [...document.querySelectorAll('.sg .sg-it')].map(x=>x.innerText.replace(/\\n/g,' '));`);
  await shot('03-url-var');
  await key('Enter');
  await wait(600);
  res.urlAfter = await js(`return document.querySelector('.ap-url').value;`);
  res.enterDidNotSend = seen.length === before;
  // --- Body editor
  await js(`q('.ap-subt span','Body').click();await s(200);q('.ap-mini-seg span','JSON').click();await s(300);`);
  res.bodyEditor = await js(`return !!document.querySelector('.ce .ce-ta') && !!document.querySelector('.ce-gut');`);
  await js(`document.querySelector('.ce-ta').focus();`);
  await typeChars('{');
  await key('Enter');
  await typeChars('"name": "{i');
  res.bodyVarSugg = await js(`return [...document.querySelectorAll('.sg .sg-v')].map(x=>x.textContent);`);
  await key('Enter');
  await typeChars('",');
  await key('Enter');
  await typeChars('"n": 12, "ok": true');
  await key('Enter');
  await typeChars('}');
  res.body = await js(`return document.querySelector('.ce-ta').value;`);
  res.gutterLines = await js(`return document.querySelectorAll('.ce-gin > div').length;`);
  res.hlClasses = await js(`return [...document.querySelectorAll('.ce-hl span')].map(x=>x.className+':'+x.textContent);`);
  await wait(400);
  res.jsonStatus = await js(`return document.querySelector('.ce-st')?.textContent;`);
  res.align = await js(`const a=getComputedStyle(document.querySelector('.ce-ta')),b=getComputedStyle(document.querySelector('.ce-hl'));return [a.fontFamily===b.fontFamily,a.fontSize===b.fontSize,a.lineHeight===b.lineHeight,a.paddingLeft===b.paddingLeft,a.paddingTop===b.paddingTop];`);
  await shot('04-body');
  // Break it: the error line is marked.
  await key('End', ['control']); await key('Backspace');
  await wait(400);
  res.badStatus = await js(`return document.querySelector('.ce-st')?.textContent;`);
  res.errLine = await js(`return [...document.querySelectorAll('.ce-gin > div')].findIndex(x=>x.classList.contains('err'))+1;`);
  await shot('05-body-bad');
  await typeChars('}');
  await key('Z', ['control']);
  res.undoRemovedBrace = await js(`return !document.querySelector('.ce-ta').value.trimEnd().endsWith('}');`);
  await key('Y', ['control']);
  // Send it and check the response gutter is aligned (one .ln per line, no overlap with fold arrow).
  await js(`const u=document.querySelector('.ap-url');u.focus();u.select();`); await key('Backspace');
  await typeChars(`http://{ip}:${webPort}/list`);
  await js(`q('.ap-subt span','认证').click();await s(200);const sel=document.querySelector('.ap-form select');sel.value='bearer';sel.dispatchEvent(new Event('change'));await s(200);setv(document.querySelector('.ap-form input.in'),'abc');`);
  await js(`q('.ap-go','发送').click();await s(1500);`);
  res.respRows = await js(`const ln=[...document.querySelectorAll('.ap-json > .ln')],jl=[...document.querySelectorAll('.ap-json > .jl')];return [ln.length,jl.length,ln.every((l,i)=>Math.abs(l.getBoundingClientRect().top-jl[i].getBoundingClientRect().top)<1)];`);
  res.twRightOfGutter = await js(`const ln=document.querySelector('.ap-json > .ln').getBoundingClientRect();const tw=document.querySelector('.ap-json .tw').getBoundingClientRect();return tw.left>=ln.right-0.5;`);
  // Extraction path suggestions from last response.
  await js(`q('.ap-subt span','响应后提取').click();await s(200);q('.ap-bulk .lk','添加提取规则').click();await s(200);const p=[...document.querySelectorAll('.ap-kv.ex .kvr input:not([type=checkbox])')][1];p.focus();p.select();`);
  await typeChars('data.l');
  res.pathSugg = await js(`return [...document.querySelectorAll('.sg .sg-v')].map(x=>x.textContent).slice(0,5);`);
  await shot('06-extract-path');
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); web.close(); app.quit();
});
app.on('window-all-closed', () => app.quit());
