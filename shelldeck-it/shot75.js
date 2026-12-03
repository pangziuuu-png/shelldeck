// 2026-12-02 feedback: (1) MySQL 结构 view: 主键 column overlapped by 默认值, (2) several statements
// -> result tabs 信息 / 结果 1 / 结果 2 like Navicat, 执行 -> 执行选中 when text is selected,
// (3) ES result: 复制 JSON. Against the real MySQL (servers.js / ports.json) and ES 19200.
const { app, BrowserWindow, ipcMain, clipboard } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const ES_PW = fs.readFileSync('C:/temp/mw/es.pw', 'utf8').trim();
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 180000);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's75-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = s.data.envs.find((e) => e.kind === 'dev');
const my = api.saveConnection({ id: '', envId: env.id, type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, database: '', name: 'mysql-dev', readOnly: false, jumpChain: [], confirmDanger: false, owner: 'personal', createdAt: 0 }, '');
api.saveConnection({ id: '', envId: env.id, type: 'es', host: '127.0.0.1', port: 19200, username: 'elastic', name: 'es-dev', readOnly: false, jumpChain: [], confirmDanger: false, owner: 'personal', createdAt: 0, es: { auth: 'basic' } }, ES_PW);
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'sys:idle']) ipcMain.handle(ch, () => 0);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots75'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };
const shot = async (n) => { await wait(500); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };

app.whenReady().then(async () => {
  // Seed a table with a primary key and defaults.
  const sid0 = (await api.openSession(my.id)).sid;
  for (const q of ['CREATE DATABASE IF NOT EXISTS s75', 'DROP TABLE IF EXISTS s75.tbl_aas_ability_info',
    "CREATE TABLE s75.tbl_aas_ability_info (id BIGINT PRIMARY KEY AUTO_INCREMENT, agent_id VARCHAR(100) NOT NULL COMMENT '智能体id', ability_id VARCHAR(100) NULL COMMENT '算法任务id', ability_name VARCHAR(500) NULL DEFAULT 'none' COMMENT '算法任务名称', tag_type VARCHAR(200) NULL, platform_ids VARCHAR(255) NULL COMMENT '归属算法平台id')",
    "INSERT INTO s75.tbl_aas_ability_info (agent_id, ability_id, ability_name, tag_type) VALUES ('a1','b1','人脸','t'),('a2','b2','车辆','t'),('a3','b3','行为','t')"]) await api.sqlRun(sid0, q, 'x');
  api.closeSession(sid0);
  s.save(); s.lock();
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.trim().startsWith(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2200);`);
  // Open a connection from the project page (the 项目 rail button only toggles the tree when it's
  // already lit, so go through the 项目 tab instead).
  const open = (name) => js(`const tab=[...document.querySelectorAll('.tabs .tab')].find(t=>t.textContent.includes('项目'));
    if(tab)tab.click();else [...document.querySelectorAll('.rail .rb')].find(b=>b.title.startsWith('项目')).click();await s(700);
    let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
    if(!card)return 'nocard';card.querySelector('.pp-open').click();await s(3500);return document.querySelector('.pane.on')?.className`);
  await open('mysql-dev');
  // (2) Two statements -> tabs.
  await js(`const ed=document.querySelector('.pane.on .sq-ed');ed.value="select * from s75.tbl_aas_ability_info limit 50;\\n\\nselect * from s75.tbl_aas_ability_info where id > 1 limit 10;\\n\\nupdate s75.tbl_aas_ability_info set tag_type='x' where id=3;";ed.dispatchEvent(new Event('input'));ed.focus();ed.setSelectionRange(0,0);await s(200);
    q('.pane.on .sqlbar .btn.pri').click();await s(2500);`);
  const tabs = await js(`const p=document.querySelector('.pane.on');return {tabs:[...p.querySelectorAll('.sq-rt')].map(t=>t.textContent+(t.classList.contains('on')?'*':'')),rows:p.querySelectorAll('.sq-rbody table tr').length-1,stacked:p.querySelectorAll('.results > .rs').length}`);
  ok('3 statements -> tabs 信息 · 结果 1 · 结果 2 (no row count on the tab; update has no result tab), 结果 1 open', JSON.stringify(tabs.tabs) === '["信息","结果 1*","结果 2"]' && tabs.stacked === 0, tabs);
  ok('结果 1 shows its 3 rows', tabs.rows === 3, tabs.rows);
  await shot('1-result1');
  await js(`q('.pane.on .sq-rt','结果 2').click();await s(400);`);
  ok('结果 2 shows 2 rows', (await js(`return document.querySelectorAll('.pane.on .sq-rbody table tr').length-1`)) === 2, '');
  await js(`q('.pane.on .sq-rt','信息').click();await s(400);`);
  const info = await js(`return [...document.querySelectorAll('.pane.on .sq-info tr')].slice(1).map(r=>r.innerText.replace(/\\s+/g,' '))`);
  ok('信息 lists all 3 statements with results / affected rows', info.length === 3 && /结果 1 · 3 行/.test(info[0]) && /影响 1 行/.test(info[2]), info);
  await shot('2-info');
  // 执行 -> 执行选中 with a selection, and it runs only the selection.
  const lbl = await js(`const ed=document.querySelector('.pane.on .sq-ed');const a=ed.value.indexOf('select * from s75.tbl_aas_ability_info where');ed.focus();ed.setSelectionRange(a, ed.value.indexOf(';', a));ed.dispatchEvent(new Event('select'));await s(200);
    const b=document.querySelector('.pane.on .sqlbar .btn.pri');return b.textContent.trim()`);
  ok('selection -> button reads 执行选中', lbl === '执行选中', lbl);
  await shot('3-selected');
  await js(`document.querySelector('.pane.on .sqlbar .btn.pri').click();await s(2000);`);
  const one = await js(`const p=document.querySelector('.pane.on');return {tabs:p.querySelectorAll('.sq-rt').length, rows:p.querySelectorAll('.results .rs table tr').length-1}`);
  ok('执行选中 runs only the selected statement (single result, no tabs, 2 rows)', one.tabs === 0 && one.rows === 2, one);
  const back = await js(`const ed=document.querySelector('.pane.on .sq-ed');ed.setSelectionRange(0,0);ed.dispatchEvent(new Event('select'));await s(200);return document.querySelector('.pane.on .sqlbar .btn.pri').textContent.trim()`);
  ok('no selection -> back to 执行', back === '执行', back);
  // (1) 结构 view of the table.
  // Pick database s75 in the picker, then right-click the table -> 查看结构.
  await js(`const sel=document.querySelector('.pane.on .sq-dbpick select, .pane.on select');const o=[...sel.options].find(x=>x.value==='s75'||x.textContent.startsWith('s75'));sel.value=o.value;sel.dispatchEvent(new Event('change'));await s(1800);
    const r=[...document.querySelectorAll('.pane.on .sq-tree .it, .pane.on .sq-tree > *')].find(x=>x.textContent.includes('tbl_aas_ability_info'));
    r.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:300,clientY:300}));await s(400);
    [...document.querySelectorAll('body *')].find(x=>x.children.length===0&&x.textContent.trim()==='查看结构'&&x.offsetParent)?.click();await s(1800);`);
  const st = await js(`const t=document.querySelector('.pane.on .sq-struct');if(!t)return null;const hs=[...t.querySelectorAll('tr')[0].children];const r1=t.querySelectorAll('tr')[1];
    const box=(el)=>{const b=el.getBoundingClientRect();return [Math.round(b.left),Math.round(b.right)];};
    const dflt=r1.children[4], pk=r1.children[5];
    const text=document.createRange();text.selectNodeContents(dflt);const tr=text.getBoundingClientRect();
    return {heads:hs.map(x=>x.textContent), pkW:Math.round(pk.getBoundingClientRect().width), pkText:pk.textContent.trim(), defaultTextRight:Math.round(tr.right), defaultCellRight:box(dflt)[1], nullW:Math.round(hs[3].getBoundingClientRect().width)}`);
  ok('结构: 主键 column wide enough, key shows 是, 默认值 text stays inside its cell', st && st.pkW >= 56 && st.pkText === '是' && st.defaultTextRight <= st.defaultCellRight + 1 && st.nullW >= 56, st);
  await shot('4-struct');
  // (3) ES: 复制 JSON.

  console.log('OPEN', await open('es-dev'));
  // Run GET _cluster/health in the request panel, then 复制 JSON.
  await js(`navigator.clipboard.writeText=async(t)=>{window.__copied=t;};`);
  const esr = await js(`for(let i=0;i<40&&!document.querySelector('.pane.on .es-meth');i++)await s(250);
    const p=document.querySelector('.pane.on');
    const m=p.querySelector('.es-meth');if(!m)return 'no es panel: '+p.className;m.value='GET';m.dispatchEvent(new Event('change'));await s(200);
    const path=m.parentElement.querySelector('input.in.mono')||[...p.querySelectorAll('input.in.mono')].find(i=>/路径/.test(i.placeholder));path.value='_cluster/health';path.dispatchEvent(new Event('input'));
    const ed=p.querySelector('.es-edw textarea');if(ed){ed.value='';ed.dispatchEvent(new Event('input'));}
    const run=[...p.querySelectorAll('.btn.pri')].find(b=>b.textContent.trim()==='执行');run?.click();
    for(let i=0;i<30;i++){await s(250);const t=p.querySelector('.es-rescol')?.innerText||'';if(/cluster_name|status/.test(t))break;}
    const cp=[...p.querySelectorAll('.es-rh .btn')].find(b=>b.textContent.includes('复制 JSON'));if(!cp)return 'nobtn: '+[...p.querySelectorAll('.es-rh')].map(x=>x.innerText.replace(/\\s+/g,' ')).join(' | ');cp.click();await s(600);return 'ok'`);
  console.log('ES', esr);
  // Read what the page wrote: navigator.clipboard is intercepted to capture it (no OS clipboard).
  const clip = await js(`return window.__copied || ''`);
  let parsed = null; try { parsed = JSON.parse(clip); } catch { /* */ }
  ok('ES 复制 JSON: clipboard holds the formatted response (cluster_name present)', parsed && parsed.cluster_name && clip.includes('\n  '), clip.slice(0, 120));
  await shot('5-es-copy');
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  app.exit(0);
});
