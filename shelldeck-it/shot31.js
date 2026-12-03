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
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's31-'))); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
for (const k of ['test', 'prod']) api.saveConnection({ id: '', envId: env(k).id, name: `${k}-ssh`, type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: k === 'prod', confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem']) ipcMain.handle(ch, () => null);
async function shot(name) { fs.mkdirSync(path.join(__dirname, 'shots31'), { recursive: true }); fs.writeFileSync(path.join(__dirname, 'shots31', name + '.png'), (await win.webContents.capturePage()).toPNG()); }
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input'));el.dispatchEvent(new Event('change'));};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 200)); return 'ERR'; });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const key = async (k, mods = []) => { win.webContents.sendInputEvent({ type: 'keyDown', keyCode: k, modifiers: mods }); win.webContents.sendInputEvent({ type: 'keyUp', keyCode: k, modifiers: mods }); await wait(80); };
const typeIn = async (sel, text) => { await js(`const el=document.querySelector(${JSON.stringify(sel)});el.focus();`); for (const ch of text) { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(10); } await wait(250); };
app.whenReady().then(async () => {
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  webPort = web.address().port;
  win = new BrowserWindow({ width: 1500, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, msg) => { if (l >= 2) console.log('CONSOLE ' + msg.slice(0, 200)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(700);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1800);`);
  const res = {};
  await js(`q('.side .grp.api-node','接口').click();await s(900);`);
  res.tabTitle = await js(`return document.querySelector('.tab.on')?.textContent;`);
  res.defaultEnv = await js(`return document.querySelector('.ap-bar-envw .tag')?.textContent;`);
  // --- 1) Login request with an extraction rule: data.token -> {token}
  await js(`const u=document.querySelector('.ap-url');u.focus();u.select();`); await key('Backspace');
  await typeIn('.ap-url', `http://{ip}:${webPort}/login`);
  await js(`const m=document.querySelector('.ap-bar-m');m.value='POST';m.dispatchEvent(new Event('change'));await s(200);`);
  await js(`q('.ap-subt span','Body').click();await s(200);q('.ap-mini-seg span','JSON').click();await s(200);setv(document.querySelector('.ce-ta'),'{"u":"admin"}');`);
  await js(`q('.ap-subt span','响应后提取').click();await s(200);q('.ap-bulk .lk','添加提取规则').click();await s(200);`);
  await shot('01-extract-rule');
  await js(`q('.ap-go','发送').click();await s(1500);`);
  res.extractBar = await js(`return document.querySelector('.ap-exbar')?.textContent;`);
  res.extractResult = await js(`return [...document.querySelectorAll('.ap-exres > div')].map(x=>x.textContent).slice(1);`);
  res.tokenStoredSecret = !fs.readFileSync(s.dataFile, 'utf8').includes('eyJ-from-login-123');
  await shot('02-extracted');
  // --- 2) New request using {token}: KV grid typing (Params with desc), Bearer {token}
  await js(`q('.ap-newb span','新建请求').click();await s(500);`);
  await js(`const u=document.querySelector('.ap-url');u.focus();u.select();`); await key('Backspace');
  await typeIn('.ap-url', `http://{ip}:${webPort}/avs/v2/api/rights/app/list`);
  res.urlFocus = await js(`return document.activeElement===document.querySelector('.ap-url');`);
  res.urlHighlight = await js(`return [...document.querySelectorAll('.ap-url-hl .v')].map(x=>x.textContent);`);
  // Params: type into the placeholder row; a real row appears and focus stays.
  await js(`q('.ap-subt span','Params').click();await s(200);`);
  await typeIn('.ap-kv .kvr.ph div:nth-child(2) input', 'pageNo');
  res.kvFocusAfterNewRow = await js(`const a=document.activeElement;return a&&a.tagName==='INPUT'&&a.value==='pageNo';`);
  await js(`const r=[...document.querySelectorAll('.ap-kv .kvr:not(.ph)')][0];r.querySelectorAll('input:not([type=checkbox])')[1].focus();`);
  for (const ch of '1') { win.webContents.sendInputEvent({ type: 'char', keyCode: ch }); await wait(10); }
  await js(`const r=[...document.querySelectorAll('.ap-kv .kvr:not(.ph)')][0];setv(r.querySelector('input.ds'),'页码');`);
  await typeIn('.ap-kv .kvr.ph div:nth-child(2) input', 'pageSize');
  await js(`const r=[...document.querySelectorAll('.ap-kv .kvr:not(.ph)')][1];setv(r.querySelectorAll('input:not([type=checkbox])')[1],'20');`);
  // The data-grid helper must not have touched our grid (no table, no colgroup).
  res.kvNotHijacked = await js(`return document.querySelectorAll('.ap-editor table, .ap-editor colgroup').length===0;`);
  res.kvLayout = await js(`const h=document.querySelector('.ap-kv .kvh');const cells=[...h.children].map(c=>Math.round(c.getBoundingClientRect().left));return cells;`);
  res.subCounts = await js(`return [...document.querySelectorAll('.ap-subt > span')].map(x=>x.textContent);`);
  // Auth: Bearer {token}
  await js(`q('.ap-subt span','认证').click();await s(200);const sel=document.querySelector('.ap-form select');sel.value='bearer';sel.dispatchEvent(new Event('change'));await s(200);setv(document.querySelector('.ap-form input.in'),'{token}');`);
  await js(`q('.ap-subt span','Params').click();await s(200);`);
  await js(`q('.ap-go','发送').click();await s(1500);`);
  res.sentWithToken = seen[seen.length - 1];
  res.respHeader = await js(`return document.querySelector('.ap-rsh')?.innerText.replace(/\\n/g,' | ');`);
  res.jsonLines = await js(`return document.querySelectorAll('.ap-json > .ln').length;`);
  await shot('03-main');
  // Fold the "list" array.
  await js(`const tw=[...document.querySelectorAll('.ap-json .jl')].find(l=>l.textContent.includes('"list"'))?.querySelector('.tw');tw&&tw.click();await s(200);`);
  res.foldedLines = await js(`return document.querySelectorAll('.ap-json > .ln').length;`);
  res.foldChip = await js(`return document.querySelector('.ap-json .fold')?.textContent;`);
  await shot('04-folded');
  // Save into a folder, then the 收藏 / 历史 segments.
  await js(`q('.ap-save','保存').click();await s(400);const ins=document.querySelectorAll('.mask input.in');setv(ins[0],'应用权益列表');setv(ins[1],'权益');q('.mask .btn.pri','保存').click();await s(700);`);
  res.savedList = await js(`return [...document.querySelectorAll('.ap-list .ap-fold, .ap-list .ap-li')].map(x=>x.textContent.trim());`);
  await js(`q('.ap-seg span','历史').click();await s(300);`);
  res.historyList = await js(`return [...document.querySelectorAll('.ap-list .ap-li')].map(x=>x.innerText.replace(/\\n/g,' ')).slice(0,3);`);
  res.historyDay = await js(`return document.querySelector('.ap-list .ap-day')?.textContent;`);
  await shot('05-history');
  await js(`q('.ap-seg span','收藏').click();await s(200);`);
  // Prod confirm still works with the new bar.
  await js(`const e=document.querySelector('.ap-bar-envw select');e.value=[...e.options].find(o=>o.textContent.includes('生产')).value;e.dispatchEvent(new Event('change'));await s(300);
    const m=document.querySelector('.ap-bar-m');m.value='DELETE';m.dispatchEvent(new Event('change'));await s(200);`);
  res.prodBar = await js(`return document.querySelector('.ap-bar').classList.contains('prod') && !!document.querySelector('.ap-pill.prod');`);
  const n0 = seen.length;
  await js(`q('.ap-go','发送').click();await s(800);`);
  res.confirmShown = await js(`return document.querySelector('.mask .dlg-head')?.textContent;`);
  await js(`q('.mask .btn','取消').click();await s(300);`);
  res.cancelSentNothing = seen.length === n0;
  console.log('RES ' + JSON.stringify(res, null, 1));
  console.log('DONE');
  api.closeAll(); web.close(); app.quit();
});
app.on('window-all-closed', () => app.quit());
