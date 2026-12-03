// Redesign batch 3a: Kafka tab laid out as the reference design, against the real broker
// (KRaft 127.0.0.1:19092, C:/temp/mw/kafka). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const KPORT = Number(process.env.KAFKA_PORT || 19092);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's63-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'kafka', host: '127.0.0.1', port: KPORT, jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, kafka: { sasl: 'none' } };
const dev = api.saveConnection({ ...base, envId: env('test').id, name: 'test-kafka', readOnly: false });
api.saveConnection({ ...base, envId: env('prod').id, name: 'prod-kafka', readOnly: true });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const T = 'll-search-events', G = 'll-search-indexer';
async function seed() {
  s.unlock('demo-master');
  const sid = (await api.openSession(dev.id)).sid;
  const topics = await api.kfTopics(sid);
  if (!topics.some((t) => t.name === T)) await api.kfCreateTopic(sid, T, 3, 1, { 'retention.ms': '604800000' });
  if (!topics.some((t) => t.name === 'll-sib-sync')) await api.kfCreateTopic(sid, 'll-sib-sync', 2, 1, {});
  for (let i = 0; i < 12; i++) await api.kfProduce(sid, T, { key: `sib-${100840 - i}`, value: JSON.stringify({ op: 'index', id: 12840 - i, struct: ['男', '女'][i % 2], region: '华东' }), partition: i % 3 });
  const groups = await api.kfGroups(sid);
  if (!groups.some((g) => g.groupId === G)) await api.kfCreateGroup(sid, G, T, 'earliest');
  api.closeSession(sid);
  s.lock();
}

const out = path.join(__dirname, 'shots63'); fs.mkdirSync(out, { recursive: true });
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
  for(let i=0;i<60&&!document.querySelector('.pane.on .kf-main .dh');i++)await s(200);await s(800);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('test-kafka');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, hp: bar?.querySelector('.hp')?.textContent, srv: bar?.querySelector('.cb-srv')?.textContent,
    btns: [...(bar?.querySelectorAll('.r button')||[])].map(x=>x.title||x.textContent.trim()), oldStatus: !!p.querySelector('.kf-status'),
    seg: [...p.querySelectorAll('.brw-l .seg button')].map(x=>x.textContent+(x.getAttribute('aria-pressed')==='true'?'*':'')),
    search: !!p.querySelector('.brw-l .searchbox svg'), items: [...p.querySelectorAll('.brw-l .lst .li')].map(x=>x.querySelector('.k').textContent+'|'+x.querySelector('.m:last-child').textContent),
    ft: p.querySelector('.brw-l .ft')?.textContent, oldTree: p.querySelectorAll('.kf-side .grp, .kf-side .h').length,
    head: p.querySelector('.kf-main .dh .k')?.textContent, meta: p.querySelector('.kf-main .dh .meta')?.textContent,
    sub: [...p.querySelectorAll('.kf-main .subtabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':'')),
    cols: [...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent), isr: p.querySelector('.kf-body .ok-t')?.textContent,
    emoji: ${EMOJI}.test(p.textContent), kpis: p.querySelectorAll('.kpis').length }`);
  ok('kafka: header strip first, name / host:port, "brokers N · version"', b.first && b.nm === 'test-kafka' && b.hp === `127.0.0.1:${KPORT}` && /^brokers 1/.test(b.srv || '') && !b.oldStatus, b);
  ok('kafka: left list as design: 主题 / 消费组 switch, search box, "N 分区", footer count', b.seg.join(',') === '主题*,消费组' && b.search && b.items.some((x) => x.startsWith(T + '|') && /3 分区/.test(x)) && /个主题/.test(b.ft) && b.oldTree === 0, b);
  ok('kafka: first topic opens by default with 分区 / 副本 / 消息 meta and 分区 / 消息浏览 / 配置 tabs', !!b.head && /分区/.test(b.meta) && /副本/.test(b.meta) && /消息/.test(b.meta) && b.sub.join(',') === '分区*,消息浏览,配置' && b.kpis === 0, b);
  // Select ll-search-events explicitly.
  const t = await js(`const p=document.querySelector('.pane.on');q('.pane.on .brw-l .li','${T}').click();for(let i=0;i<30&&!p.querySelector('.kf-body table.tbl td');i++)await s(150);await s(600);
    return {head:p.querySelector('.kf-main .dh .k')?.textContent, meta:p.querySelector('.kf-main .dh .meta')?.textContent, cols:[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent), rows:p.querySelectorAll('.kf-body table.tbl tr').length-1, leader:p.querySelector('.kf-body table.tbl tr:nth-of-type(2) td:nth-child(2)')?.textContent, isr:p.querySelector('.kf-body .ok-t')?.textContent, send:[...p.querySelectorAll('.kf-main .dh .r .btn')].map(x=>x.textContent.trim())}`);
  ok('topic 分区 table: 分区 / Leader / 副本 / ISR / 起始 offset / 最新 offset, broker-N, 完整, 消息 total', t.head === T && t.cols.join(',') === '分区,Leader,副本,ISR,起始 offset,最新 offset' && t.rows === 3 && /^broker-\d/.test(t.leader) && t.isr === '完整' && /消息 \d/.test(t.meta) && t.send.includes('发送消息'), t);
  await shot('1-kafka-topic-dark');
  // 消息浏览: fields + table of offset / 时间 / key / value; click a row shows full value.
  const m = await js(`const p=document.querySelector('.pane.on');q('.pane.on .subtabs [role=tab]','消息浏览').click();for(let i=0;i<30&&!p.querySelector('.kf-msgs table.tbl td');i++)await s(200);await s(300);
    const fl=[...p.querySelectorAll('.kf-browse .field .fl')].map(x=>x.textContent);const cols=[...p.querySelectorAll('.kf-msgs table.tbl th')].map(x=>x.textContent);const n=p.querySelectorAll('.kf-msgs table.tbl tr').length-1;
    p.querySelectorAll('.kf-msgs table.tbl tr')[1].click();await s(300);return {fl, cols, n, open:p.querySelector('.kf-msgs .kf-open .kf-val')?.textContent, btns:[...p.querySelectorAll('.kf-browse .kf-bar > .btn')].map(x=>x.textContent.trim())}`);
  ok('消息浏览: 分区 / 起始 offset / 条数 fields, 读取 / 发送消息, table offset / 时间 / key / value', m.fl.slice(0, 3).join(',') === '分区,起始 offset,条数' && m.btns.includes('读取') && m.btns.includes('发送消息') && m.cols.join(',') === 'offset,时间,key,value' && m.n >= 1, m);
  ok('消息浏览: clicking a row shows the full JSON value', /"op": "index"/.test(m.open || ''), m.open);
  await shot('2-kafka-msgs');
  // 配置: 配置项 / 值 / 来源 with 主题覆盖 tag for retention.ms.
  const c = await js(`const p=document.querySelector('.pane.on');q('.pane.on .subtabs [role=tab]','配置').click();for(let i=0;i<30&&!p.querySelector('.kf-body table.tbl td');i++)await s(150);await s(200);
    return {cols:[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent), first:p.querySelector('.kf-body table.tbl tr:nth-of-type(2)')?.textContent, edit:!!q('.pane.on .kf-body .btn','修改配置')}`);
  ok('配置: 配置项 / 值 / 来源, overrides first tagged 主题覆盖, 修改配置 button', c.cols.join(',') === '配置项,值,来源' && /retention\.ms/.test(c.first) && /主题覆盖/.test(c.first) && c.edit, c);
  // 更多 menu keeps 扩分区 / 修改配置 / 清空 / 删除.
  const mm = await js(`q('.pane.on .kf-main .dh .ibtn[title="更多"]').click();await s(250);const items=[...document.querySelectorAll('.ctxmenu > *')].map(x=>x.textContent.trim());document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));await s(200);return items`);
  ok('topic 更多 menu: 修改配置 / 扩分区 / 清空消息 / 删除主题', ['修改配置', '扩分区', '清空消息', '删除主题'].every((k) => mm.some((x) => x.startsWith(k))), mm);

  // 消费组 mode.
  const g = await js(`const p=document.querySelector('.pane.on');q('.pane.on .brw-l .seg button','消费组').click();await s(300);q('.pane.on .brw-l .li','${G}').click();
    for(let i=0;i<30&&!p.querySelector('.kf-body .lagbar');i++)await s(200);await s(500);
    return {items:[...p.querySelectorAll('.brw-l .lst .li')].map(x=>x.textContent), ft:p.querySelector('.brw-l .ft')?.textContent, head:p.querySelector('.kf-main .dh .k')?.textContent, meta:p.querySelector('.kf-main .dh .meta')?.textContent,
      sub:[...p.querySelectorAll('.kf-main .subtabs [role=tab]')].map(x=>x.textContent), cols:[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent), bars:p.querySelectorAll('.kf-body .lagbar').length,
      reset:[...p.querySelectorAll('.kf-main .dh .r .btn')].map(x=>x.textContent.trim()), item:p.querySelector('.brw-l .li[aria-selected=true] .m')?.textContent}`);
  ok('消费组 list + detail: 状态 / 成员 / 总积压 meta, 消费积压 / 成员 tabs, lag bars, 重置 offset', g.head === G && /状态/.test(g.meta) && /成员/.test(g.meta) && /总积压/.test(g.meta) && g.sub.join(',') === '消费积压,成员' && g.cols.slice(0, 5).join(',') === '主题,分区,已提交,最新,积压' && g.bars >= 3 && g.reset.includes('重置 offset…') && /个消费组/.test(g.ft), g);
  ok('消费组 list shows the lag figure once the group was opened', /积压|无积压/.test(g.item || ''), g.item);
  const mb = await js(`const p=document.querySelector('.pane.on');q('.pane.on .subtabs [role=tab]','成员').click();await s(800);return p.querySelector('.kf-body .rk-empty')?.textContent || p.querySelector('.kf-body table.tbl tr:first-child')?.textContent`);
  ok('成员: empty state "当前没有成员" (no consumer running)', /没有成员/.test(mb || ''), mb);
  await shot('3-kafka-group');

  // Read-only production.
  await openConn('prod-kafka');
  const ro = await js(`const p=document.querySelector('.pane.on');return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0]),
    hdrBtns:[...p.querySelectorAll('.ctool .r button')].map(x=>x.title||x.textContent.trim()), send:!!q('.pane.on .kf-main .dh .btn','发送消息')}`);
  ok('read-only prod: 只读 tag, red bar, no 新建 / 发送消息', ro.nm === 'prod-kafka' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && ro.order[0] === 'ctool' && ro.order[1] === 'ro-bar' && !ro.hdrBtns.includes('新建') && !ro.send, ro);
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('4-kafka-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
