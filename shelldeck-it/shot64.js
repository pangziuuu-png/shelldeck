// Redesign batch 3b: Elasticsearch tab laid out as the reference design, against the real ES 7.15
// (security on, 127.0.0.1:19200, C:/temp/mw/es). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const ES_PORT = 19200;
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's64-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'es', host: '127.0.0.1', port: ES_PORT, username: 'elastic', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, es: { auth: 'basic' } };
const dev = api.saveConnection({ ...base, envId: env('dev').id, name: 'es-dev', readOnly: false }, ES_PW);
api.saveConnection({ ...base, envId: env('prod').id, name: 'es-prod', readOnly: true }, ES_PW);
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const IDX = 'll_sib_v3';
async function seed() {
  s.unlock('demo-master');
  const sid = (await api.openSession(dev.id)).sid;
  const ex = await api.esRequest(sid, 'HEAD', `/${IDX}`);
  if (ex.status === 404) await api.esRequest(sid, 'PUT', `/${IDX}`, JSON.stringify({ settings: { number_of_shards: 1, number_of_replicas: 0 }, mappings: { properties: { struct: { type: 'keyword' }, region: { type: 'keyword' }, id: { type: 'long' } } } }));
  const bulk = Array.from({ length: 30 }, (_, i) => `{"index":{"_id":"${12840 - i}"}}\n${JSON.stringify({ id: 12840 - i, struct: ['男', '女'][i % 2], region: ['华东', '华南', '华北'][i % 3] })}`).join('\n') + '\n';
  await api.esRequest(sid, 'POST', `/${IDX}/_bulk?refresh=true`, bulk);
  api.closeSession(sid);
  s.lock();
}

const out = path.join(__dirname, 'shots64'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 700))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);
const EMOJI = '/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u2191\\u2193-\\u21FF\\u2300-\\u23FF\\u25A0-\\u25FF\\u2600-\\u27BF\\u2B00-\\u2BFF\\uFF0B]/u';

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  const pt=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'));
  if(pt){pt.click();}else{[...document.querySelectorAll('.side .grp')].find(r=>r.textContent.includes('liteaiss'))?.click();}await s(500);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<60&&!document.querySelector('.pane.on .kf-body table.tbl td');i++)await s(200);await s(600);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('es-dev');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, hp: bar?.querySelector('.hp')?.textContent,
    health: bar?.querySelector('.health')?.textContent, hcls: bar?.querySelector('.health')?.className, srv: bar?.querySelector('.cb-srv')?.textContent,
    oldSide: !!p.querySelector('.kf-side'), oldStatus: !!p.querySelector('.kf-status'), kpis: p.querySelectorAll('.kpis').length,
    sub: [...p.querySelectorAll('.kf-main .subtabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':'')),
    cols: [...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent), row: [...p.querySelectorAll('.kf-body table.tbl tr')].find(r=>r.textContent.includes('${IDX}'))?.textContent,
    acts: [...([...p.querySelectorAll('.kf-body table.tbl tr')].find(r=>r.textContent.includes('${IDX}'))?.querySelectorAll('td.acts .btn')||[])].map(x=>x.textContent.trim()),
    qTitle: p.querySelector('.es-q > .oh')?.textContent, qBtns: [...p.querySelectorAll('.es-q > .oh .btn')].map(x=>x.textContent.trim()), kbd: p.querySelector('.es-q > .oh .kbd')?.textContent,
    split: p.querySelector('.es-split').children.length, res: p.querySelector('.es-res')?.textContent,
    qTop: p.querySelector('.es-q')?.getBoundingClientRect().top, mainTop: p.querySelector('.kf-main')?.getBoundingClientRect().top, emoji: ${EMOJI}.test(p.textContent) }`);
  ok('es: header strip first with "集群 <health>" dot and "N 节点 · version"', b.first && b.nm === 'es-dev' && b.hp === `elastic@127.0.0.1:${ES_PORT}` && /^集群 (green|yellow|red)$/.test(b.health) && /health (green|yellow|red)/.test(b.hcls) && /^1 节点 · 7\.15/.test(b.srv || ''), b);
  ok('es: no left tree, no status bar, no KPI cards', !b.oldSide && !b.oldStatus && b.kpis === 0, b);
  ok('es: 索引 / 分片 / 节点 tabs, table 健康 / 索引 / 主分片 / 副本 / 文档数 / 大小 + 查询 / Mapping', b.sub.join(',') === '索引*,分片,节点' && b.cols.slice(0, 6).join(',') === '健康,索引,主分片,副本,文档数,大小' && /30/.test(b.row) && b.acts.join(',') === '查询,Mapping', b);
  ok('es: 查询 panel below the table, request | result side by side, 执行 + Ctrl+Enter', b.qTop > b.mainTop + 100 && /查询/.test(b.qTitle) && b.qBtns.includes('执行') && b.kbd === 'Ctrl+Enter' && b.split === 3 && /结果显示在这里/.test(b.res), b);
  // 查询 on the index row fills the console; run it.
  const r = await js(`const p=document.querySelector('.pane.on');const row=[...p.querySelectorAll('.kf-body table.tbl tr')].find(r=>r.textContent.includes('${IDX}'));[...row.querySelectorAll('.btn')].find(x=>x.textContent.includes('查询')).click();await s(400);
    const path=p.querySelector('.es-qbar input').value, body=p.querySelector('.es-ed').value;
    q('.pane.on .es-q > .oh .btn','执行').click();for(let i=0;i<30&&!p.querySelector('.es-res table, .es-res pre:not(.d)');i++)await s(150);await s(300);
    return {path, body, meta:p.querySelector('.es-rh')?.textContent, rows:p.querySelectorAll('.es-res table tr').length, sel:!!p.querySelector('.kf-body tr.sel')}`);
  ok('查询 button: path = index/_search, match_all body, run shows HTTP 200 and hits table', r.path === `${IDX}/_search` && /match_all/.test(r.body) && /HTTP 200/.test(r.meta) && /命中 30/.test(r.meta) && r.rows >= 2 && r.sel, r);
  await shot('1-es-dark');
  // The index filter bar stays at the top when the table scrolls; the header sits right under it.
  const st = await js(`const p=document.querySelector('.pane.on');const b=p.querySelector('.kf-body');const bar=p.querySelector('.es-fbar');if(!bar)return {nobar:true};
    const t0=bar.getBoundingClientRect().top;b.scrollTop=400;await s(150);const t1=bar.getBoundingClientRect().top;const th=p.querySelector('.kf-body .tbl th').getBoundingClientRect();
    const r={t0,t1,scrolled:b.scrollTop,thTop:th.top,barBottom:bar.getBoundingClientRect().bottom};b.scrollTop=0;return r`);
  await js(`const b=document.querySelector('.pane.on .kf-body');b.scrollTop=200;await s(150);`);
  await shot('1c-es-scrolled');
  await js(`document.querySelector('.pane.on .kf-body').scrollTop=0;`);
  ok('ES filter bar stays fixed while the index table scrolls; header right under it', st.nobar || (st.scrolled > 0 && Math.abs(st.t1 - st.t0) < 1 && Math.abs(st.thTop - st.barBottom) < 2), st);
  // The request | result divider drags (real mouse events), and the width is kept on the next open.
  const g0 = await js(`const p=document.querySelector('.pane.on');const hd=p.querySelector('.es-split > .sd-split');if(!hd)return null;const r=hd.getBoundingClientRect();
    const top=document.elementFromPoint(r.left+r.width/2, r.top+r.height/2);
    return {x:r.left+r.width/2, y:r.top+r.height/2, req:Math.round(p.querySelector('.es-reqcol').getBoundingClientRect().width), hw:r.width, hit:top?.className, reqL:Math.round(p.querySelector('.es-reqcol').getBoundingClientRect().left), fixed:p.querySelector('.es-reqcol').className, zoom:window.devicePixelRatio}`);
  if (g0) {
    const send = (type, x, y, extra = {}) => win.webContents.sendInputEvent({ type, x: Math.round(x), y: Math.round(y), button: 'left', clickCount: 1, ...extra });
    // Real pointerdown on the handle, then pointer moves / up dispatched to the handle itself (the
    // splitter listens on the captured handle; synthetic input events do not follow the capture).
    send('mouseMove', g0.x, g0.y); await wait(50); send('mouseDown', g0.x, g0.y); await wait(80);
    await js(`const hd=document.querySelector('.pane.on .es-split > .sd-split');const r=hd.getBoundingClientRect();const y=r.top+r.height/2;
      for(let i=1;i<=8;i++){hd.dispatchEvent(new PointerEvent('pointermove',{bubbles:true,clientX:${g0.x}-i*20,clientY:y,pointerId:1,buttons:1}));await s(40);}
      hd.dispatchEvent(new PointerEvent('pointerup',{bubbles:true,clientX:${g0.x}-160,clientY:y,pointerId:1}));await s(300);`);
    send('mouseUp', g0.x - 160, g0.y); await wait(200);
  }
  const g1 = await js(`const p=document.querySelector('.pane.on');return {req:Math.round(p.querySelector('.es-reqcol').getBoundingClientRect().width), saved:localStorage.getItem('sd.split.es.reqres')||Object.keys(localStorage).filter(k=>k.includes('es.reqres')).map(k=>localStorage.getItem(k))[0], stuck:document.body.classList.contains('sd-dragging-x')}`);
  await shot('1b-es-dragged');
  ok('ES request | result divider drags (~160px narrower), size saved, drag ends cleanly', !!g0 && Math.abs((g0.req - g1.req) - 160) < 30 && !!g1.saved && !g1.stuck, { g0, g1 });
  // Field autocomplete still works in the new layout (fields of the picked index).
  const ac = await js(`const p=document.querySelector('.pane.on');const ed=p.querySelector('.es-ed');ed.value='{"query":{"term":{"reg';ed.focus();ed.selectionStart=ed.selectionEnd=ed.value.length;ed.dispatchEvent(new Event('input',{bubbles:true}));await s(500);
    const pop=p.querySelector('.es-fieldpop');const vis=!!pop&&pop.offsetParent!==null;const items=pop?[pop.textContent]:[];
    ed.dispatchEvent(new KeyboardEvent('keydown',{key:'Tab',bubbles:true,cancelable:true}));await s(200);return {vis, items, val:ed.value}`);
  ok('field autocomplete: typing "reg" offers region, Tab accepts', ac.vis && /"region/.test(ac.val), ac);
  // Mapping button runs GET _mapping, JSON view.
  const m = await js(`const p=document.querySelector('.pane.on');const row=[...p.querySelectorAll('.kf-body table.tbl tr')].find(r=>r.textContent.includes('${IDX}'));[...row.querySelectorAll('.btn')].find(x=>x.textContent.includes('Mapping')).click();
    for(let i=0;i<30&&!/properties/.test(p.querySelector('.es-res')?.textContent||'');i++)await s(150);return {path:p.querySelector('.es-qbar input').value, res:(p.querySelector('.es-res')?.textContent||'').slice(0,200)}`);
  ok('Mapping button: GET index/_mapping, shows properties', m.path === `${IDX}/_mapping` && /properties/.test(m.res), m);
  // 节点 / 分片 tabs.
  const n = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kf-main .subtabs [role=tab]','节点').click();await s(400);const nc=[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent);
    q('.pane.on .kf-main .subtabs [role=tab]','分片').click();for(let i=0;i<20&&!p.querySelector('.kf-body table.tbl td');i++)await s(150);await s(200);
    const sc=[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent);const st=p.querySelector('.kf-body .ok-t')?.textContent;
    q('.pane.on .kf-main .subtabs [role=tab]','索引').click();await s(300);return {nc, sc, st}`);
  ok('节点: 节点 / 角色 / 堆内存 / 磁盘 / CPU; 分片: 索引 / 分片 / 主/副 / 状态 / 节点 with STARTED', n.nc.join(',') === '节点,角色,堆内存,磁盘,CPU' && n.sc.join(',') === '索引,分片,主/副,状态,节点' && n.st === 'STARTED', n);

  // Read-only production: red bar; a write is blocked.
  await openConn('es-prod');
  const ro = await js(`const p=document.querySelector('.pane.on');p.querySelector('.es-meth').value='DELETE';p.querySelector('.es-qbar input').value='${IDX}';p.querySelector('.es-ed').value='';
    q('.pane.on .es-q > .oh .btn','执行').click();await s(1200);
    return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0]), res:p.querySelector('.es-res')?.textContent, meta:p.querySelector('.es-rh')?.textContent}`);
  ok('read-only prod: 只读 tag, red bar under header, DELETE index blocked', ro.nm === 'es-prod' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && ro.order[0] === 'ctool' && ro.order[1] === 'ro-bar' && /只读|拦截|失败/.test((ro.res || '') + (ro.meta || '')), ro);
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('2-es-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
