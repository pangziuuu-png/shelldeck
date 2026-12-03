// Redesign batch 3c: ZooKeeper tab laid out as the reference design, against the real ZK 3.8
// (127.0.0.1:12181, C:/temp/mw/zk). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const ZK_PORT = 12181;
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's65-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'zk', host: '127.0.0.1', port: ZK_PORT, jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
const dev = api.saveConnection({ ...base, envId: env('dev').id, name: 'zk-dev', readOnly: false });
api.saveConnection({ ...base, envId: env('prod').id, name: 'zk-prod', readOnly: true });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const P = '/linglong/config/search';
async function seed() {
  s.unlock('demo-master');
  const sid = (await api.openSession(dev.id)).sid;
  for (const p of ['/linglong', '/linglong/config', P, '/linglong/config/auth', '/linglong/workers']) {
    try { await api.zkCreate(sid, p, p === P ? '{"pageSize":8,"timeoutMs":3000,"index":"ll_sib_v3"}' : p.endsWith('auth') ? 'auth.url=http://auth-service:8080' : '', false); } catch { /* exists */ }
  }
  const cur = await api.zkGet(sid, P);
  await api.zkSet(sid, P, '{"pageSize":8,"timeoutMs":3000,"index":"ll_sib_v3"}', cur.stat.version, 'zk-dev');
  api.closeSession(sid);
  s.lock();
}

const out = path.join(__dirname, 'shots65'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 700))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);
const EMOJI = '/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u2191\\u2193-\\u21FF\\u2300-\\u23FF\\u25A0-\\u25FF\\u2600-\\u27BF\\u2B00-\\u2BFF\\uFF0B\\u24D8]/u';

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  const pt=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'));
  if(pt){pt.click();}else{[...document.querySelectorAll('.side .grp')].find(r=>r.textContent.includes('liteaiss'))?.click();}await s(500);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<60&&!document.querySelector('.pane.on .kf-main .dh');i++)await s(200);await s(800);`);
const goPath = (p) => js(`const i=document.querySelector('.pane.on .brw-l .hd .in');i.value='${p}';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));for(let k=0;k<30&&document.querySelector('.pane.on .kf-main .dh .k')?.textContent!=='${p}';k++)await s(150);await s(400);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('zk-dev');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, hp: bar?.querySelector('.hp')?.textContent, srv: bar?.querySelector('.cb-srv')?.textContent,
    btns: [...(bar?.querySelectorAll('.r button')||[])].map(x=>x.title||x.textContent.trim()), oldStatus: !!p.querySelector('.kf-status'), oldRight: !!p.querySelector('.zk-work'),
    pathIn: p.querySelector('.brw-l .hd .in')?.value, tree: [...p.querySelectorAll('.brw-l .lst .li .k')].map(x=>x.textContent), icons: p.querySelectorAll('.brw-l .lst .li .ic svg').length,
    ft: p.querySelector('.brw-l .ft')?.textContent, emoji: ${EMOJI}.test(p.textContent) }`);
  ok('zk: header strip first with server info and 新建节点', b.first && b.nm === 'zk-dev' && b.hp === `127.0.0.1:${ZK_PORT}` && b.btns.includes('新建节点') && !b.oldStatus && !b.oldRight, b);
  ok('zk: left = path box + tree with folder / node icons + footer', b.pathIn === '/' && b.tree.includes('/') && b.tree.includes('linglong') && b.tree.includes('zookeeper') && b.icons >= 3 && !!b.ft && !b.emoji, b);
  await goPath(P);
  const d = await js(`const p=document.querySelector('.pane.on');return {head:p.querySelector('.kf-main .dh .k')?.textContent, meta:p.querySelector('.kf-main .dh .meta')?.textContent, btns:[...p.querySelectorAll('.kf-main .dh .r .btn')].map(x=>x.textContent.trim()),
    sub:[...p.querySelectorAll('.kf-main .subtabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':'')), seg:[...p.querySelectorAll('.zk-dbar .seg button')].map(x=>x.textContent+(x.getAttribute('aria-pressed')==='true'?'*':'')),
    ta:p.querySelector('.zk-ta')?.value, ro:p.querySelector('.zk-ta')?.readOnly, save:p.querySelector('.zk-dbar .btn.pri')?.disabled, selTree:p.querySelector('.brw-l .li[aria-selected=true] .k')?.textContent, expanded:[...p.querySelectorAll('.brw-l .li[aria-expanded=true] .k')].map(x=>x.textContent)}`);
  ok('zk: path Enter reveals node, tree expanded and highlighted', d.head === P && d.selTree === 'search' && d.expanded.includes('linglong') && d.expanded.includes('config'), d);
  ok('zk: detail header 版本 / 子节点 / 大小, buttons 复制路径 / 删除', /版本 \d/.test(d.meta) && /子节点 0/.test(d.meta) && /大小 \d+ B/.test(d.meta) && d.btns.join(',') === '复制路径,删除', d);
  ok('zk: 数据 / ACL / 子节点 (0) / 集群 tabs; JSON / 文本 / Hex / properties; editable, 保存 disabled until changed', d.sub.join(',') === '数据*,ACL,子节点 (0),集群' && d.seg.join(',') === 'JSON*,文本,Hex,properties' && /"pageSize": 8/.test(d.ta) && d.ro === false && d.save === true, d);
  await shot('1-zk-dark');
  // Edit and save, version bumps.
  const sv = await js(`const p=document.querySelector('.pane.on');const ta=p.querySelector('.zk-ta');ta.value=ta.value.replace('"pageSize": 8','"pageSize": 9');ta.dispatchEvent(new Event('input',{bubbles:true}));
    const en=!p.querySelector('.zk-dbar .btn.pri').disabled;p.querySelector('.zk-dbar .btn.pri').click();for(let i=0;i<30&&!/"pageSize": 9/.test(document.querySelector('.pane.on .zk-ta')?.value||'');i++)await s(150);await s(400);
    return {en, ta:document.querySelector('.pane.on .zk-ta')?.value, meta:document.querySelector('.pane.on .kf-main .dh .meta')?.textContent}`);
  ok('zk: editing enables 保存; save writes and reloads (pageSize 9)', sv.en && /"pageSize": 9/.test(sv.ta), sv);
  // ACL and 集群 tabs.
  const a = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kf-main .subtabs [role=tab]','ACL').click();await s(300);const ac=[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent);const perm=p.querySelector('.kf-body table.tbl tr:nth-of-type(2) td:last-child')?.textContent;
    q('.pane.on .kf-main .subtabs [role=tab]','集群').click();for(let i=0;i<30&&!p.querySelector('.zk-cluster .srv');i++)await s(150);await s(300);
    const srv=p.querySelector('.zk-cluster .srv')?.textContent;[...p.querySelectorAll('.zk-cluster .fw span')].find(x=>x.textContent==='ruok')?.click();await s(800);
    return {ac, perm, srv, four:p.querySelector('.zk-cluster .zk-out')?.textContent, hdr:document.querySelector('.pane.on .ctool .cb-srv')?.textContent}`);
  ok('ACL tab: scheme / id / 权限 (cdrwa letters)', a.ac.join(',') === 'scheme,id,权限' && /^[cdrwa]+$/.test(a.perm || ''), a);
  ok('集群 tab: server card + four-letter command ruok -> imok; header shows role', /standalone|leader|follower/.test(a.srv || '') && /imok/.test(a.four || '') && /台 · (standalone|leader)/.test(a.hdr || ''), a);
  // Parent folder: 子节点 tab lists children with 打开.
  await goPath('/linglong/config');
  const c = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kf-main .subtabs [role=tab]','子节点').click();await s(500);return {rows:[...p.querySelectorAll('.kf-body table.tbl tr')].slice(1).map(r=>r.children[0].textContent), open:[...p.querySelectorAll('.kf-body table.tbl td.acts .btn')].map(x=>x.textContent.trim())}`);
  ok('子节点 tab: children listed with 打开', c.rows.includes('search') && c.rows.includes('auth') && c.open.every((x) => x === '打开'), c);
  // Pattern search in the path box.
  const sr = await js(`const p=document.querySelector('.pane.on');const i=p.querySelector('.brw-l .hd .in');i.value='search';i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));for(let k=0;k<30&&!p.querySelector('.brw-l .zk-srh');k++)await s(150);await s(300);
    return {hdr:p.querySelector('.brw-l .zk-srh')?.textContent, items:[...p.querySelectorAll('.brw-l .lst .li .k')].map(x=>x.textContent)}`);
  ok('path box: a bare word searches, results listed', /搜到 \d+ 个/.test(sr.hdr || '') && sr.items.some((x) => /\/linglong\/config\/search/.test(x)), sr);
  // Read-only production.
  await openConn('zk-prod');
  await goPath(P);
  const ro = await js(`const p=document.querySelector('.pane.on');return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0]),
    hdr:[...p.querySelectorAll('.ctool .r button')].map(x=>x.title||x.textContent.trim()), btns:[...p.querySelectorAll('.kf-main .dh .r .btn')].map(x=>x.textContent.trim()), ro:p.querySelector('.zk-ta')?.readOnly, save:!!p.querySelector('.zk-dbar .btn.pri')}`);
  ok('read-only prod: 只读 tag, red bar, no 新建节点 / 删除 / 保存, data read-only', ro.nm === 'zk-prod' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && ro.order[1] === 'ro-bar' && !ro.hdr.includes('新建节点') && ro.btns.join(',') === '复制路径' && ro.ro === true && !ro.save, ro);
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('2-zk-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
