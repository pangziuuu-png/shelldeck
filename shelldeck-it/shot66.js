// Redesign batch 3d: Nacos tab laid out as the reference design, against the real Nacos 2.3
// (standalone, auth on, 127.0.0.1:8848, C:/temp/mw/nacos). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api, GuardBlocked } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 150000);

const NPORT = 8848, NPASS = 'nacos';
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's66-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'nacos', host: '127.0.0.1', port: NPORT, username: 'nacos', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0, nacos: { contextPath: '/nacos' } };
const dev = api.saveConnection({ ...base, envId: env('dev').id, name: 'nacos-dev', readOnly: false }, NPASS);
api.saveConnection({ ...base, envId: env('prod').id, name: 'nacos-prod', readOnly: true }, NPASS);
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => {
    try { return { ok: true, value: await api[m](...a) }; }
    catch (e) { if (e instanceof GuardBlocked) return { ok: false, error: e.message, guard: { readOnly: e.readOnly, reason: e.verdict.reason } }; return { ok: false, error: e.message || String(e) }; }
  });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const BODY = 'server:\n  port: 10002\nlinglong:\n  search:\n    page-size: 8\n    timeout-ms: 3000\n';
async function seed() {
  s.unlock('demo-master');
  const sid = (await api.openSession(dev.id)).sid;
  for (const [id, g, body, t] of [['linglong-api.yaml', 'DEFAULT_GROUP', BODY, 'yaml'], ['linglong-search.properties', 'DEFAULT_GROUP', 'search.index=ll_sib_v3\n', 'properties'], ['common-redis.yaml', 'COMMON', 'spring:\n  redis:\n    port: 6379\n', 'yaml']]) {
    const cur = await api.ncConfig(sid, '', g, id).catch(() => null);
    await api.ncPublish(sid, '', g, id, body, t, cur?.md5 ?? '', 'nacos-dev');
  }
  api.closeSession(sid);
  s.lock();
}

const out = path.join(__dirname, 'shots66'); fs.mkdirSync(out, { recursive: true });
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
  for(let i=0;i<60&&!document.querySelector('.pane.on .nc-list .lst .li');i++)await s(200);await s(600);`);

app.whenReady().then(async () => {
  await seed();
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('nacos-dev');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, hp: bar?.querySelector('.hp')?.textContent, ns: !!bar?.querySelector('select.nc-nssel'),
    btns: [...(bar?.querySelectorAll('.r button')||[])].map(x=>x.title||x.textContent.trim()), oldSide: !!p.querySelector('.nc-side'), oldStatus: !!p.querySelector('.kf-status'),
    seg: [...p.querySelectorAll('.brw-l .seg button')].map(x=>x.textContent+(x.getAttribute('aria-pressed')==='true'?'*':'')), search: p.querySelector('.brw-l .searchbox .in')?.placeholder,
    items: [...p.querySelectorAll('.brw-l .lst .li')].map(x=>x.querySelector('.k').textContent+'|'+(x.querySelector('.m')?.textContent||'')), icons: p.querySelectorAll('.brw-l .lst .li .ic svg').length,
    ft: p.querySelector('.brw-l .ft')?.textContent, emoji: ${EMOJI}.test(p.textContent) }`);
  ok('nacos: header strip with namespace picker and 新建配置', b.first && b.nm === 'nacos-dev' && b.hp === `nacos@127.0.0.1:${NPORT}` && b.ns && b.btns.includes('新建配置') && !b.oldSide && !b.oldStatus, b);
  ok('nacos: list as design: search "Data ID / Group", file icons, group shown when not DEFAULT, footer count + namespace', /Data ID \/ Group/.test(b.search) && b.items.some((x) => x === 'linglong-api.yaml|') && b.items.some((x) => x === 'common-redis.yaml|COMMON') && b.icons >= 3 && /个配置 · 命名空间/.test(b.ft) && !b.emoji, b);
  // Open linglong-api.yaml.
  const e = await js(`const p=document.querySelector('.pane.on');q('.pane.on .brw-l .li','linglong-api.yaml').click();for(let i=0;i<30&&!p.querySelector('.nc-ed');i++)await s(150);await s(400);
    return {k:p.querySelector('.kf-main .dh .k')?.textContent, meta:p.querySelector('.kf-main .dh .meta')?.textContent, pub:p.querySelector('.kf-main .dh .r .btn.pri'), pubDis:p.querySelector('.kf-main .dh .r .btn.pri')?.disabled, pubTxt:p.querySelector('.kf-main .dh .r .btn.pri')?.textContent,
      sub:[...p.querySelectorAll('.kf-main .subtabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':'')), gut:p.querySelectorAll('.nc-edit .gut span').length, ed:p.querySelector('.nc-ed')?.value, chk:p.querySelector('.nc-ef')?.textContent}`);
  ok('config header: Data ID · Group / 格式 / MD5, 发布 disabled until edited', e.k === 'linglong-api.yaml' && /Group DEFAULT_GROUP/.test(e.meta) && /格式 yaml/.test(e.meta) && /MD5 [0-9a-f]{8}/.test(e.meta) && e.pubTxt === '发布' && e.pubDis === true, e);
  ok('tabs 编辑 / 发布前对比 / 历史版本 / 监听者; editor with line numbers; format check', e.sub.join(',') === '编辑*,发布前对比,历史版本,监听者' && e.gut === BODY.split('\n').length && /page-size: 8/.test(e.ed) && /YAML|格式/.test(e.chk), e);
  await shot('1-nacos-dark');
  // Edit: 发布 enables, 放弃修改 shows, dirty dot on 发布前对比; 发布 jumps to diff first.
  const d = await js(`const p=document.querySelector('.pane.on');const ta=p.querySelector('.nc-ed');ta.value=ta.value.replace('page-size: 8','page-size: 9');ta.dispatchEvent(new Event('input',{bubbles:true}));await s(500);
    const a={pubDis:p.querySelector('.kf-main .dh .r .btn.pri')?.disabled, discard:[...p.querySelectorAll('.kf-main .dh .r .btn')].some(x=>x.textContent.includes('放弃修改')), dot:!!p.querySelector('.subtabs .dot-dirty'), unpub:[...p.querySelectorAll('.brw-l .li .m')].some(x=>x.textContent==='未发布'), focus:document.activeElement?.classList.contains('nc-ed')};
    p.querySelector('.kf-main .dh .r .btn.pri').click();for(let i=0;i<30&&!p.querySelector('.kf-body .nc-diff, .kf-body .nc-ln');i++)await s(150);await s(300);
    return {...a, onDiff:p.querySelector('.subtabs [aria-selected=true]')?.textContent, diffAdd:p.querySelectorAll('.kf-body .nc-ln.add, .kf-body .add').length}`);
  ok('editing: 发布 enabled, 放弃修改 + dirty dot + 未发布 in list, focus kept', d.pubDis === false && d.discard && d.dot && d.unpub && d.focus, d);
  ok('发布 shows 发布前对比 first with the changed line', /发布前对比/.test(d.onDiff || '') && d.diffAdd >= 1, d);
  // Publish from the diff, confirm in dialog.
  const pb = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kf-main .dh .r .btn.pri','发布').click();for(let i=0;i<20&&!document.querySelector('.mask .btn.pri, .mask .btn.dan');i++)await s(150);
    const dlg=document.querySelector('.mask')?.textContent||'';[...document.querySelectorAll('.mask .btn')].find(x=>x.textContent.includes('确认发布'))?.click();
    for(let i=0;i<30&&p.querySelector('.subtabs .dot-dirty');i++)await s(200);await s(500);return {dlg:dlg.slice(0,120), dirty:!!p.querySelector('.subtabs .dot-dirty'), ed:p.querySelector('.nc-ed')?.value}`);
  ok('publish: confirm dialog, then published (no dirty, editor shows page-size 9)', /确认发布/.test(pb.dlg) && !pb.dirty && /page-size: 9/.test(pb.ed || ''), pb);
  // 历史版本 table and 监听者.
  const h = await js(`const p=document.querySelector('.pane.on');q('.pane.on .kf-main .subtabs [role=tab]','历史版本').click();for(let i=0;i<30&&!p.querySelector('.kf-body table.tbl td');i++)await s(150);await s(200);
    const cols=[...p.querySelectorAll('.kf-body table.tbl th')].map(x=>x.textContent);const acts=[...(p.querySelector('.kf-body table.tbl tr:nth-of-type(2) td.acts')?.querySelectorAll('.btn')||[])].map(x=>x.textContent.trim());
    q('.pane.on .kf-main .subtabs [role=tab]','监听者').click();await s(800);return {cols, acts, ls:p.querySelector('.kf-body')?.textContent}`);
  ok('历史版本: 版本时间 / 操作人 / 操作 with 对比 / 回滚到此版本', h.cols.slice(0, 3).join(',') === '版本时间,操作人,操作' && h.acts.join(',') === '对比,回滚到此版本', h);
  ok('监听者: table or empty state', /客户端 IP|没有客户端在监听/.test(h.ls || ''), h.ls);
  // 更多 holds 跨环境对比 / 删除.
  const mm = await js(`q('.pane.on .kf-main .dh .ibtn[title="更多"]').click();await s(250);const items=[...document.querySelectorAll('.ctxmenu > *')].map(x=>x.textContent.trim());document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));await s(200);return items`);
  ok('更多: 跨环境对比 / 删除配置', mm.some((x) => x.startsWith('跨环境对比')) && mm.some((x) => x.startsWith('删除配置')), mm);
  // 服务 mode still works.
  const sv = await js(`const p=document.querySelector('.pane.on');q('.pane.on .brw-l .seg button','服务').click();await s(1200);return {ft:p.querySelector('.brw-l .ft')?.textContent, empty:p.querySelector('.kf-main')?.textContent.slice(0,80)}`);
  ok('服务 mode: footer "N 个服务"', /个服务 · 命名空间/.test(sv.ft || ''), sv);
  // Read-only production.
  await openConn('nacos-prod');
  const ro = await js(`const p=document.querySelector('.pane.on');q('.pane.on .brw-l .li','linglong-api.yaml').click();for(let i=0;i<30&&!p.querySelector('.nc-ed');i++)await s(150);await s(300);
    return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, bar:p.querySelector(':scope > .ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0]),
      hdr:[...p.querySelectorAll('.ctool .r button')].map(x=>x.title||x.textContent.trim()), pub:!!p.querySelector('.kf-main .dh .r .btn.pri'), ro:p.querySelector('.nc-ed')?.readOnly}`);
  ok('read-only prod: 只读 tag, red bar, no 新建配置 / 发布, editor read-only', ro.nm === 'nacos-prod' && ro.tag === '只读' && /只读保护已开/.test(ro.bar || '') && ro.order[1] === 'ro-bar' && !ro.hdr.includes('新建配置') && !ro.pub && ro.ro === true, ro);
  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('2-nacos-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
