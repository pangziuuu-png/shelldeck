// Redesign stage 2c: Redis tab (header strip with 新建 Key / 命令库, read-only bar, line icons in key
// detail, value rows, output panel) against redis-memory-server from servers.js. Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's61-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'redis', host: '127.0.0.1', port: ports.redis, redis: { mode: 'standalone', db: 0 }, jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
const dev = api.saveConnection({ ...base, envId: env('dev').id, name: 'redis-dev', readOnly: false }, 'redispw');
api.saveConnection({ ...base, envId: env('prod').id, name: 'redis-prod', readOnly: true }, 'redispw');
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
  const sid = (await api.openSession(dev.id)).sid;
  const run = (cmd) => api.redisExec ? api.redisExec(sid, cmd, 'redis-dev') : api.redisCommand(sid, cmd, 'redis-dev');
  for (const c of [
    'HSET linglong:dict:struct male 男 female 女 unknown 未知', 'EXPIRE linglong:dict:struct 3600',
    'SET linglong:token:ops eyJhbGciOiJIUzI1NiJ9.abc', 'EXPIRE linglong:token:ops 1800',
    'RPUSH linglong:search:recent a b c', 'SADD linglong:online:users ops admin', 'ZADD linglong:rank:hot 1284 男 902 华东',
  ]) await run(c);
  api.closeSession(sid);
  s.lock();
}

const out = path.join(__dirname, 'shots61'); fs.mkdirSync(out, { recursive: true });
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
  for(let i=0;i<50&&!document.querySelector('.pane.on .kl .k');i++)await s(200);await s(500);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('redis-dev');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, env: bar?.querySelector('.tag.t-dev')?.textContent, hp: bar?.querySelector('.hp')?.textContent,
    srv: bar?.querySelector('.cb-srv')?.textContent, btns: [...(bar?.querySelectorAll('.r button')||[])].map(x=>x.textContent.trim()), ro: !!p.querySelector('.ro-bar'),
    inrowBtns: [...p.querySelectorAll('.cons-in .btn')].map(x=>x.textContent.trim()), keys: p.querySelectorAll('.kl .k').length,
    chips: [...p.querySelectorAll('.kmeta .chip')].map(x=>x.textContent+(x.getAttribute('aria-pressed')==='true'?'*':'')), scanBtn: [...p.querySelectorAll('.rp-top .btn')].some(x=>x.textContent.trim()==='SCAN'),
    foot: p.querySelector('.keys .kf')?.textContent, outOpen: !p.querySelector('.rp-mid').classList.contains('out-closed'), ohTitle: p.querySelector('.cons-oh')?.textContent,
    out: p.querySelector('.out')?.textContent, search: !!p.querySelector('.rp-search svg'), midH: p.querySelector('.rp-mid')?.getBoundingClientRect().height }`);
  ok('redis: header strip first, name / env / host:port, server version', b.first && b.nm === 'redis-dev' && b.env && b.hp === `127.0.0.1:${ports.redis}` && b.srv && !/连接中/.test(b.srv), b);
  ok('redis: header buttons 新建 Key / 命令库, no red bar on dev', b.btns.join(',') === '新建 Key,命令库' && !b.ro, b);
  ok('redis: type chips 全部 / string / hash / list / set / zset, no SCAN button', b.chips.join(',') === '全部*,string,hash,list,set,zset' && !b.scanBtn && b.search && b.keys >= 5, b);
  ok('redis: footer "已扫描 N / total"', /已扫描 \d+ \/ \d+/.test(b.foot || ''), b.foot);
  ok('redis: command panel open by default, titled 命令, shows 已连接', b.outOpen && /^命令/.test(b.ohTitle || '') && /已连接 127\.0\.0\.1/.test(b.out || '') && !b.inrowBtns.some((x) => x.includes('命令库')), b);
  ok('redis: content gets the height', b.midH > 400, b.midH);
  // A type chip filters the list.
  const ch = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kmeta .chip','hash').click();await s(200);const n=[...p.querySelectorAll('.kl .k .kt')].map(x=>x.textContent);q('.pane.on .kmeta .chip','全部').click();await s(200);return {n, all:p.querySelectorAll('.kl .k').length}`);
  ok('type chip: hash shows only hash keys, 全部 restores', ch.n.length >= 1 && ch.n.every((x) => x === 'hash') && ch.all >= 5, ch);

  // Open the hash key.
  const d = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kl .k','linglong:dict:struct').click();for(let i=0;i<20&&!p.querySelector('.dbody table');i++)await s(150);await s(200);
    const hd=p.querySelector('.dhd');return {k:hd.querySelector('.k')?.textContent, btns:[...hd.querySelectorAll('.btn')].map(x=>x.textContent.trim()), btnIcons:hd.querySelectorAll('.btn svg').length,
      meta:hd.querySelector('.meta')?.textContent, more:!!hd.querySelector('.ibtn[title="更多"]'), sub:!!p.querySelector('.dsub'),
      emoji:${EMOJI}.test(hd.textContent), rowActs:p.querySelectorAll('.dbody .rk-acts .ibtn svg').length, rows:p.querySelectorAll('.dbody table tr').length,
      add:p.querySelector('.rk-addrow .btn')?.textContent, addIcon:!!p.querySelector('.rk-addrow .btn svg'), bodyEmoji:${EMOJI}.test(p.querySelector('.dbody').textContent)}`);
  ok('key detail as design: TTL / 大小 / 元素, buttons 设置 TTL / 复制 / 删除 (+ 更多), no extra sub line', d.k === 'linglong:dict:struct' && /TTL/.test(d.meta) && /大小/.test(d.meta) && /元素 3/.test(d.meta) && d.btns.join(',') === '设置 TTL,复制,删除' && d.btnIcons === 3 && d.more && !d.sub && !d.emoji, d);
  // 更多 holds 刷新 / 重命名.
  const mo = await js(`q('.pane.on .dhd .ibtn[title="更多"]').click();await s(250);const items=[...document.querySelectorAll('.ctxmenu > *')].map(x=>x.textContent.trim());document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));await s(200);return items`);
  ok('key detail 更多: 刷新 / 重命名', mo.includes('刷新') && mo.some((x) => x.startsWith('重命名')), mo);
  ok('hash rows: edit / delete icon buttons, 添加字段 with icon', d.rows === 4 && d.rowActs === 6 && d.add === '添加字段' && d.addIcon && !d.bodyEmoji, d);

  // Run a command; output panel opens with icon buttons.
  const c = await js(`const p=document.querySelector('.pane.on');const i=p.querySelector('.cons-in input');i.focus();i.value='HGET linglong:dict:struct male';i.dispatchEvent(new Event('input',{bubbles:true}));
    i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(900);
    const oh=p.querySelector('.cons-oh');return {open:!p.querySelector('.rp-mid').classList.contains('out-closed'), out:p.querySelector('.out')?.textContent, ohBtns:[...oh.querySelectorAll('.btn')].map(x=>x.textContent.trim()), ohIcons:oh.querySelectorAll('.btn svg').length, ohEmoji:${EMOJI}.test(oh.textContent)}`);
  ok('command: HGET prints 男, output panel open with 清空 / 收起 icons', c.open && /男/.test(c.out || '') && c.ohBtns.join(',') === '清空,收起' && c.ohIcons === 2 && !c.ohEmoji, c);
  await shot('1-redis-dark');
  const tg = await js(`const p=document.querySelector('.pane.on');q('.pane.on .cons-oh .btn','收起').click();await s(300);const t=p.querySelector('.cons-in .btn');return {closed:p.querySelector('.rp-mid').classList.contains('out-closed'), t:t.textContent, icon:!!t.querySelector('svg')}`);
  ok('output collapse: toggle shows 输出 with icon', tg.closed && tg.t === '输出' && tg.icon, tg);

  // Read-only production: red bar, no 新建 Key, no write buttons, write command blocked.
  await openConn('redis-prod');
  const ro = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kl .k','linglong:dict:struct').click();await s(800);
    const i=p.querySelector('.cons-in input');i.focus();i.value='DEL linglong:token:ops';i.dispatchEvent(new Event('input',{bubbles:true}));i.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));await s(900);
    return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0]),
      btns:[...p.querySelectorAll('.ctool .r button')].map(x=>x.textContent.trim()), dbtns:[...p.querySelectorAll('.dhd .btn')].map(x=>x.textContent.trim()), out:p.querySelector('.out')?.textContent}`);
  ok('read-only prod: 只读 tag, red bar under header, only 命令库 in header', ro.nm === 'redis-prod' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && ro.order[0] === 'ctool' && ro.order[1] === 'ro-bar' && ro.btns.join(',') === '命令库', ro);
  ok('read-only prod: key detail only 复制; DEL blocked', ro.dbtns.join(',') === '复制' && /只读|拦截/.test(ro.out || ''), ro);
  await shot('2-redis-prod-ro');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('3-redis-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
