// Redesign stage 2b: MySQL tab (header strip, read-only bar, line icons in tree / sub-tabs /
// query bar / table view) against mysql-memory-server from servers.js. Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's60-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, database: 'linglong', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
const dev = api.saveConnection({ ...base, envId: env('dev').id, name: 'mysql-dev', readOnly: false }, '');
api.saveConnection({ ...base, envId: env('prod').id, name: 'mysql-prod', readOnly: true }, '');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

async function seed() {
  s.unlock('demo-master');
  const boot = api.saveConnection({ ...base, envId: env('dev').id, name: 'boot', database: '', readOnly: false }, '');
  const sid = (await api.openSession(boot.id)).sid;
  for (const q of [
    'CREATE DATABASE IF NOT EXISTS linglong',
    'DROP TABLE IF EXISTS linglong.ll_sib_record',
    "CREATE TABLE linglong.ll_sib_record (id INT PRIMARY KEY AUTO_INCREMENT, struct_name VARCHAR(16), sib_no VARCHAR(16), region VARCHAR(8), status INT, created_at DATETIME)",
    'CREATE OR REPLACE VIEW linglong.v_daily AS SELECT region, COUNT(*) n FROM linglong.ll_sib_record GROUP BY region',
  ]) await api.sqlRun(sid, q, 'boot');
  const rows = Array.from({ length: 60 }, (_, i) => `('${['男', '女', '未知'][i % 3]}','SIB-${88000 + i}',${i % 7 ? `'${['华东', '华南', '华北'][i % 3]}'` : 'NULL'},${i % 5 ? 1 : 2},'2026-11-${String(10 + (i % 19)).padStart(2, '0')} 10:00:00')`);
  await api.sqlRun(sid, `INSERT INTO linglong.ll_sib_record (struct_name,sib_no,region,status,created_at) VALUES ${rows.join(',')}`, 'boot');
  api.closeSession(sid);
  api.deleteConnection ? api.deleteConnection(boot.id) : (s.data.connections = s.data.connections.filter((c) => c.id !== boot.id));
  s.save(); s.lock();
}

const out = path.join(__dirname, 'shots60'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 700))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);
const EMOJI = '/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u21FF\\u2300-\\u23FF\\u25A0-\\u25FF\\u2600-\\u27BF\\u2B00-\\u2BFF\\uFF0B]/u';

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  const pt=[...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'));
  if(pt){pt.click();}else{[...document.querySelectorAll('.side .grp')].find(r=>r.textContent.includes('liteaiss'))?.click();}await s(500);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<50&&!document.querySelector('.pane.on .sq-tree .li');i++)await s(200);await s(500);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('mysql-dev');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    cls: p.className, first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, env: bar?.querySelector('.tag.t-dev')?.textContent,
    hp: bar?.querySelector('.hp')?.textContent, srv: bar?.querySelector('.cb-srv')?.textContent, refresh: !!bar?.querySelector('.r button[title="刷新库表"]'),
    oldStatus: !!p.querySelector('.kf-status'), ro: !!p.querySelector('.ro-bar'),
    treeEmoji: ${EMOJI}.test(p.querySelector('.sq-tree')?.textContent||''), treeIcons: p.querySelectorAll('.sq-tree .ti svg').length,
    dbSel: p.querySelector('.dbtree > .hd select')?.value, dbOpts: [...(p.querySelector('.dbtree > .hd select')?.options||[])].map(o=>o.value),
    tables: [...p.querySelectorAll('.sq-tree .li .k')].map(x=>x.textContent), sec: [...p.querySelectorAll('.sq-tree .tsec')].map(x=>x.textContent),
    rowCount: p.querySelector('.sq-tree .li .m')?.textContent, nested: p.querySelectorAll('.sq-tree .l1, .sq-tree .l2, .sq-tree .tw').length,
    subTabs: !!p.querySelector('.sq-tabs'),
    barFirst: [...p.querySelector('.sq-edbox').children].find(x=>!x.hidden)?.classList.contains('sqlbar'),
    barBtns: [...p.querySelectorAll('.sqlbar .btn')].map(x=>x.textContent.trim()), barEmoji: ${EMOJI}.test(p.querySelector('.sqlbar')?.textContent||''),
    gut: p.querySelectorAll('.sq-edbox .editor .gut span').length,
    kbd: p.querySelector('.sqlbar .kbd')?.textContent, edH: p.querySelector('.sq-ed')?.getBoundingClientRect().height }`);
  ok('sql: header strip first, name / env / user@host:port, server version, 刷新库表', b.first && b.nm === 'mysql-dev' && b.env && b.hp === `root@127.0.0.1:${ports.mysql.port}` && b.srv && !/连接中/.test(b.srv) && b.refresh, b);
  ok('sql: bottom status bar gone, no red bar on dev', !b.oldStatus && !b.ro, b);
  ok('sql: database picker + flat table list with row counts, 视图 section, no nesting', b.dbSel === 'linglong' && b.dbOpts.includes('shop') && b.tables.includes('ll_sib_record') && b.tables.includes('v_daily') && b.sec.includes('视图') && b.rowCount && b.nested === 0 && !b.treeEmoji && b.treeIcons >= 2, b);
  ok('sql: no inner query tabs; editor has line numbers', !b.subTabs && b.gut >= 1, b);
  ok('sql: query bar as design: 执行 / 格式化 / 命令库 / 历史 + Ctrl+Enter', b.barFirst && b.barBtns.join(',') === '执行,格式化,命令库,历史,新增查询' && b.kbd === 'Ctrl+Enter' && !b.barEmoji && b.edH > 80, b);

  // Run a query from the editor.
  const r = await js(`const p=document.querySelector('.pane.on');const ed=p.querySelector('.sq-ed');ed.value='SELECT id, struct_name, region FROM linglong.ll_sib_record ORDER BY id LIMIT 5';
    q('.pane.on .sqlbar .btn','执行').click();for(let i=0;i<30&&!p.querySelector('.results .rs table');i++)await s(150);await s(200);
    return {rows:p.querySelectorAll('.results .rs table tr').length, head:p.querySelector('.results .rs .rh')?.textContent, csv:!!p.querySelector('.results .rs .rh .btn svg'), stat:p.querySelector('.sqlbar > .d')?.textContent, nulls:p.querySelectorAll('.results td.null').length}`);
  ok('query: 5 rows + header, 行 / ms, CSV button with icon, stat in bar', r.rows === 6 && /5 行/.test(r.head) && / ms/.test(r.head) && r.csv && /1 条语句/.test(r.stat || ''), r);
  await shot('1-sql-query-dark');

  // 新增查询: a second query with its own SQL and results; switching back restores the first.
  const nq = await js(`const p=document.querySelector('.pane.on');const before=p.querySelector('.sq-qtabs')?.hidden;
    q('.pane.on .sqlbar .btn','新增查询').click();await s(300);
    const a={tabsShown:!p.querySelector('.sq-qtabs').hidden, tabs:[...p.querySelectorAll('.sq-qtabs .sq-qt:not(.add)')].map(x=>x.textContent), ed:p.querySelector('.sq-ed').value, res:p.querySelector('.sq-lower .results')?.textContent};
    const ed=p.querySelector('.sq-ed');ed.value='SELECT COUNT(*) AS n FROM linglong.ll_sib_record';q('.pane.on .sqlbar .btn','执行').click();for(let i=0;i<30&&!/60/.test(p.querySelector('.sq-lower .results')?.textContent||'');i++)await s(150);await s(200);
    const b={res2:p.querySelector('.sq-lower .results')?.textContent.slice(0,80)};
    p.querySelectorAll('.sq-qtabs .sq-qt:not(.add)')[0].click();await s(300);
    const c={ed1:p.querySelector('.sq-ed').value, rows1:p.querySelectorAll('.sq-lower .results .rs table tr').length, sel:p.querySelector('.sq-qtabs [aria-selected=true]')?.textContent};
    p.querySelectorAll('.sq-qtabs .sq-qt:not(.add)')[1].click();await s(300);
    const d={ed2:p.querySelector('.sq-ed').value, res2b:p.querySelector('.sq-lower .results')?.textContent.slice(0,80)};
    return {before,...a,...b,...c,...d}`);
  ok('新增查询: tabs appear, new query starts empty', nq.before === true && nq.tabsShown && nq.tabs.length === 2 && nq.ed === '' && !/ll_sib_record/.test(nq.res || ''), nq);
  await shot('1b-sql-two-queries');
  ok('新增查询: each query keeps its own SQL and results when switching', /COUNT/.test(nq.ed2) && /60/.test(nq.res2b || '') && /ORDER BY id LIMIT 5/.test(nq.ed1) && nq.rows1 === 6 && /查询 1/.test(nq.sel || ''), nq);
  // Close the second query (it has SQL: confirm dialog), back to one query, tabs hidden.
  const cq = await js(`const p=document.querySelector('.pane.on');p.querySelectorAll('.sq-qtabs .sq-qt:not(.add)')[1].querySelector('.x').click();await s(300);
    [...document.querySelectorAll('.mask .btn')].find(x=>x.textContent.trim()==='关闭')?.click();await s(300);
    return {n:p.querySelectorAll('.sq-qtabs .sq-qt:not(.add)').length, hidden:p.querySelector('.sq-qtabs').hidden, ed:p.querySelector('.sq-ed').value}`);
  ok('close query: confirm, back to one query, strip hidden, first query intact', cq.n === 1 && cq.hidden && /ORDER BY id LIMIT 5/.test(cq.ed), cq);

  // Click a table (single click, as in the design): select * goes into the editor, rows show below.
  const t = await js(`const p=document.querySelector('.pane.on');const row=[...p.querySelectorAll('.sq-tree .li')].find(x=>x.textContent.includes('ll_sib_record'));row.click();
    for(let i=0;i<30&&!p.querySelector('.sq-grid table tr td');i++)await s(150);await s(300);
    const foot=p.querySelector('.sq-foot');return {sel:p.querySelector('.sq-tree .li[aria-selected=true] .k')?.textContent, sql:p.querySelector('.sq-ed').value, pk:!!p.querySelector('.sq-grid th .pk svg'),
      footFirst:p.querySelector('.sq-tv')?.firstElementChild===foot, footText:foot.textContent,
      footEmoji:${EMOJI}.test(foot?.textContent||''), pager:[...foot.querySelectorAll('button[aria-label]')].map(x=>x.getAttribute('aria-label')),
      btns:[...foot.querySelectorAll('.btn')].map(x=>x.textContent.trim()), size:foot.querySelector('select')?.value, rows:p.querySelectorAll('.sq-grid tr').length, edStill:!!p.querySelector('.sq-ed')}`);
  ok('table click: highlighted, select * in editor, editor stays, grid below with PK icon', t.sel === 'll_sib_record' && /select \*/i.test(t.sql) && /ll_sib_record/.test(t.sql) && t.edStill && t.pk && t.rows > 10, t);
  ok('result bar above grid: 行 · ms · 双击单元格可修改, pager, 50 行/页, 导出 CSV, no emoji', t.footFirst && /60 行/.test(t.footText) && / ms/.test(t.footText) && /双击单元格可修改/.test(t.footText) && t.pager.includes('上一页') && t.pager.includes('下一页') && t.size === '50' && t.btns.includes('导出 CSV') && !t.footEmoji, t);
  // 查看 menu reaches 结构, and 回到数据 comes back.
  const v = await js(`const p=document.querySelector('.pane.on');q('.pane.on .sq-foot .btn','查看').click();await s(250);[...document.querySelectorAll('.ctxmenu > *')].find(x=>x.textContent.trim()==='结构').click();await s(600);
    const a={alt:getComputedStyle(p.querySelector('.sq-alt')).display!=='none', cols:p.querySelectorAll('.sq-alt tr').length};q('.pane.on .sq-foot .btn','回到数据').click();for(let i=0;i<20&&!p.querySelector('.sq-grid table tr td');i++)await s(150);await s(200);
    return {...a, back:getComputedStyle(p.querySelector('.sq-grid')).display!=='none'}`);
  ok('查看 menu: 结构 shows columns, 回到数据 returns to the grid', v.alt && v.cols >= 7 && v.back, v);

  // Edit a cell: dirty tag appears.
  const e = await js(`const p=document.querySelector('.pane.on');const td=p.querySelectorAll('.sq-grid tr')[1].children[2];td.dispatchEvent(new MouseEvent('dblclick',{bubbles:true}));await s(300);
    const inp=p.querySelector('.sq-grid .sq-cell');if(!inp)return {noInput:true};inp.value='测试';inp.dispatchEvent(new Event('input',{bubbles:true}));inp.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(400);
    const foot=p.querySelector('.sq-foot');return {tag:foot.querySelector('.tag.t-ro')?.textContent, btns:[...foot.querySelectorAll('.btn')].map(x=>x.textContent.trim())}`);
  ok('table edit: "1 处修改未提交" tag, 撤销修改 / 提交修改…', /1 处修改未提交/.test(e.tag || '') && e.btns.includes('撤销修改') && e.btns.includes('提交修改…'), e);
  await shot('2-sql-table-edit');
  await js(`q('.pane.on .sq-foot .btn','撤销修改').click();await s(300);`);

  // Read-only production connection: red bar, hint, write SQL blocked.
  await openConn('mysql-prod');
  const ro = await js(`const p=document.querySelector('.pane.on');const ed=p.querySelector('.sq-ed');ed.value="DELETE FROM linglong.ll_sib_record";q('.pane.on .sqlbar .btn','执行').click();
    for(let i=0;i<30&&!p.querySelector('.results .res.bad');i++)await s(150);
    return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, hint:p.querySelector('.sqlbar .hint')?.textContent,
      order:[...p.children].map(x=>x.className.split(' ')[0]), blocked:p.querySelector('.results .res.bad')?.textContent, ban:!!p.querySelector('.results .res.bad svg')}`);
  ok('read-only prod: 只读 tag, red bar under header, hint in query bar', ro.nm === 'mysql-prod' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && /拦截写 SQL/.test(ro.hint || '') && ro.order[0] === 'ctool' && ro.order[1] === 'ro-bar', ro);
  ok('read-only prod: DELETE blocked with icon', !!ro.blocked && ro.ban, ro);
  await shot('3-sql-prod-ro');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('4-sql-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  api.closeAll?.();
  app.exit(0);
});
