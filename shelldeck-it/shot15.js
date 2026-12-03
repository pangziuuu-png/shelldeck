// ES v10: collapse cluster info, example on method change, field autocomplete in the editor.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
app.disableHardwareAcceleration();
const http = require('http');
function es(method, p, body) {
  return new Promise((res, rej) => {
    const rq = http.request({ host: '127.0.0.1', port: 19200, method, path: p, auth: `elastic:${ES_PW}`, headers: body ? { 'Content-Type': p.includes('_bulk') ? 'application/x-ndjson' : 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, (r) => { let b = ''; r.on('data', (d) => (b += d)); r.on('end', () => res(b)); });
    rq.on('error', rej); if (body) rq.write(body); rq.end();
  });
}

const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's15d-')));
store.unlock('demo-master');
let win;
const api = new Api(store, (ch, ...a) => win && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss' });
const dev = store.data.envs.find((e) => e.kind === 'dev');
api.saveConnection({ id: '', envId: dev.id, host: '127.0.0.1', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, name: '172.16.28.131-es', type: 'es', port: 19200, username: 'elastic', es: { auth: 'basic' } }, ES_PW);
store.save(); store.lock();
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
  fs.mkdirSync(path.join(__dirname, 'shots15'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'shots15', name + '.png'), (await win.webContents.capturePage()).toPNG());
}
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>{const x=[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&x.textContent.includes(t));if(!x)throw new Error('missing '+sel+' '+t);return x};${code}})()`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  // orders index with a few typed fields
  await es('DELETE', '/orders');
  await es('PUT', '/orders', JSON.stringify({ mappings: { properties: { order_no: { type: 'keyword' }, order_id: { type: 'long' }, user_name: { type: 'keyword' }, amount: { type: 'double' }, status: { type: 'keyword' }, created_at: { type: 'date' } } } }));
  await es('POST', '/orders/_bulk?refresh=true', Array.from({ length: 20 }, (_, i) => `{"index":{}}\n${JSON.stringify({ order_no: `SN${30000 + i}`, order_id: i, user_name: '华明', amount: 100 + i, status: i % 2 ? 'paid' : 'shipped', created_at: Date.now() - i * 3600000 })}`).join('\n') + '\n');
  win = new BrowserWindow({ width: 1600, height: 960, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) console.log('CONSOLE ' + msg); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html'));
  await wait(700);
  const res = {};
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');pw.value='demo-master';document.querySelector('.lock .btn.pri').click();await s(1500);
    q('.side .h.i2','es').dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(3000);
    q('.kf-side .h','orders').click();await s(1200);`);
  await shot('01-default');
  // Collapse cluster info
  res.collapse = await js(`q('.es-collapse','◂').click();await s(500);
    const mid=document.querySelector('.es-mid');const strip=mid.querySelector('.es-strip');
    return {collapsed:mid.classList.contains('collapsed'),stripVisible:strip.offsetParent!==null,consoleW:Math.round(document.querySelector('.es-q').getBoundingClientRect().width)};`);
  await shot('02-collapsed');
  // Expand again
  await js(`q('.es-strip','集群').click();await s(500);`);
  // Method change fills example
  res.example = await js(`const ed=document.querySelector('.es-ed');ed.value='';const sel=document.querySelector('.es-meth');sel.value='POST';sel.dispatchEvent(new Event('change'));await s(400);
    return {path:document.querySelector('.es-qbar input').value, bodyHasQuery:ed.value.includes('query'), bodyLen:ed.value.length};`);
  await shot('03-example');
  // Field autocomplete: type "orders/_search" path already; type a field prefix in body
  res.autocomplete = await js(`const ed=document.querySelector('.es-ed');document.querySelector('.es-qbar input').value='orders/_search';
    ed.value='{"query":{"term":{"ord';ed.focus();ed.selectionStart=ed.selectionEnd=ed.value.length;ed.dispatchEvent(new Event('input',{bubbles:true}));await s(400);
    const pop=document.querySelector('.es-fieldpop');const vis=pop&&pop.offsetParent!==null;
    const items=pop?[...pop.querySelectorAll('.es-fp-it')].map(x=>x.textContent):[];
    return {vis,items};`);
  await shot('04-autocomplete');
  // Accept with Tab
  res.accepted = await js(`const ed=document.querySelector('.es-ed');ed.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));await s(200);return ed.value;`);
  console.log('RES ' + JSON.stringify(res));
  console.log('DONE');
  api.closeAll(); app.quit();
});
app.on('window-all-closed', () => app.quit());
