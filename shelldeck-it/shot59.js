// Redesign stage 2a: SSH tab (header strip, read-only bar, side panel tabs, SFTP list) against
// the test SSH server (servers.js on 127.0.0.1:2222). Asserts, then screenshots.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 120000);

const PORT = Number(process.env.SSH_PORT || 2222);
const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 's59-')));
s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
const env = (k) => s.data.envs.find((e) => e.kind === k);
const base = { id: '', type: 'ssh', host: '127.0.0.1', port: PORT, username: 'test', jumpChain: [], confirmDanger: true, owner: 'personal', createdAt: 0 };
api.saveConnection({ ...base, envId: env('dev').id, name: 'app-01', readOnly: false }, 'test');
api.saveConnection({ ...base, envId: env('prod').id, name: 'prod-01', readOnly: true }, 'test');
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'dlg:saveFile', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));

const out = path.join(__dirname, 'shots59'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 600))); };
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));${code}})()`).catch((e) => 'JSERR ' + e);
const EMOJI = '/[\\u{1F300}-\\u{1FAFF}\\u2190-\\u21FF\\u2300-\\u23FF\\u2600-\\u27BF\\u2B00-\\u2BFF]/u';

const openConn = (name) => js(`[...document.querySelectorAll('.rail .rb')].find(x=>x.title&&x.title.includes('项目')).click();await s(600);
  [...document.querySelectorAll('.tab')].find(t=>t.textContent.includes('项目'))?.click();await s(400);
  let card;for(let i=0;i<20&&!card;i++){card=[...document.querySelectorAll('.pp-card')].find(x=>x.offsetParent&&x.textContent.includes('${name}'));if(!card)await s(150);}
  card.querySelector('.pp-open').click();
  for(let i=0;i<40&&!document.querySelector('.pane.on .sftp-files .list .frow, .pane.on .sftp-files .list .d');i++)await s(200);await s(600);
  const pi=document.querySelector('.pane.on .sftp-files .sftp-path input');pi.value='/conf';pi.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
  for(let i=0;i<20&&!document.querySelector('.pane.on .sftp-files .frow[data-f]');i++)await s(150);await s(300);`);

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1440, height: 860, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  // Right-click defaults to "paste"; switch to the menu so it can be checked.
  await js(`localStorage.clear();localStorage.setItem('sd.settings',JSON.stringify({rightClick:'menu'}));location.reload();`); await wait(1500);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  await openConn('app-01');
  const b = await js(`const p=document.querySelector('.pane.on');const bar=p.querySelector(':scope > .ctool');return {
    bar: !!bar, first: p.firstElementChild===bar, nm: bar?.querySelector('.nm')?.textContent, env: bar?.querySelector('.tag.t-dev')?.textContent,
    hp: bar?.querySelector('.hp')?.textContent, btns: [...(bar?.querySelectorAll('.r button')||[])].map(x=>x.title||x.textContent.trim()),
    emoji: ${EMOJI}.test(bar?.textContent||''), oldTools: !!p.querySelector('.term-tools'), ro: !!p.querySelector('.ro-bar'),
    tabs: [...p.querySelectorAll('.side-tabs [role=tab]')].map(x=>x.textContent+(x.getAttribute('aria-selected')==='true'?'*':'')),
    oldSeg: p.querySelectorAll('.sh-seg').length,
    rows: p.querySelectorAll('.sftp-files .frow').length, rowIcons: p.querySelectorAll('.sftp-files .frow .fi svg.od-icon').length,
    table: !!p.querySelector('.sftp-files table'), up: p.querySelector('.sftp-files .frow .fn')?.textContent,
    tip: p.querySelector('.sftp-files .frow[data-f]')?.title,
    listEmoji: ${EMOJI}.test(p.querySelector('.sftp-files .list')?.textContent||''), acts: p.querySelectorAll('.sftp-files .sftp-acts .ibtn').length,
    queueLeft: !!p.querySelector('.tp-left .queue, .tp-left .xfer'), xferHidden: p.querySelector('.sftp-files > .xfer')?.hidden,
    termH: p.querySelector('.term-wrap')?.getBoundingClientRect().height, leftH: p.querySelector('.tp-left')?.getBoundingClientRect().height, dot: document.querySelector('.tab.on .dot, .tab .dot')?.className }`);
  ok('ssh: header strip is first, shows name / env / user@host:port', b.bar && b.first && b.nm === 'app-01' && b.env && b.hp === `test@127.0.0.1:${PORT}`, b);
  ok('ssh: header buttons as design: 录制 / 命令库 / 搜索 / 分屏 / 重连 / 侧栏, no emoji', b.btns.length === 6 && /日志/.test(b.btns[0]) && b.btns[3] === '在分屏中打开' && !b.btns.includes('更多') && !b.emoji, b.btns);
  ok('ssh: terminal takes the whole left column (no transfer queue under it)', !b.queueLeft && Math.abs(b.termH - b.leftH) < 4 && b.xferHidden === true, b);
  ok('sftp: plain rows (no table), ".." first, 修改时间 / 权限 in tooltip', !b.table && b.up === '..' && /修改时间/.test(b.tip || '') && /权限/.test(b.tip || ''), b);
  ok('ssh: old floating toolbar and segmented control are gone', !b.oldTools && b.oldSeg === 0, b);
  ok('ssh: non read-only connection has no red bar', !b.ro, b);
  ok('ssh: side tabs 文件 / 监控 / 探测, 文件 selected', b.tabs.join(',') === '文件*,监控,探测', b.tabs);
  ok('sftp: list rows have line icons, no emoji', b.rows >= 2 && b.rowIcons === b.rows && !b.listEmoji && b.acts === 4, b);
  ok('ssh: terminal has height', b.termH > 300, b.termH);
  await shot('1-ssh-dark');

  // Side tabs switch the panel; width stays.
  const sw = await js(`const p=document.querySelector('.pane.on');const w0=p.querySelector('.side-slot').getBoundingClientRect().width;
    q('.pane.on .side-tabs [role=tab]','监控').click();await s(500);
    const r1={mon:getComputedStyle(p.querySelector('.mon')).display!=='none', files:p.querySelector('.sftp-files').style.display, sel:p.querySelector('.side-tabs [aria-selected=true]').textContent, w:p.querySelector('.side-slot').getBoundingClientRect().width};
    q('.pane.on .side-tabs [role=tab]','探测').click();await s(800);
    const r2={probe:p.querySelector('.sftp-probe').classList.contains('on'), np:!!p.querySelector('.sftp-probe .np'), mon:getComputedStyle(p.querySelector('.mon')).display};
    q('.pane.on .side-tabs [role=tab]','文件').click();await s(400);
    return {w0, r1, r2, back:p.querySelector('.sftp-files').style.display, probeOff:!p.querySelector('.sftp-probe').classList.contains('on')}`);
  ok('side tabs: 监控 shows monitor, hides files, keeps width', sw.r1.mon && sw.r1.files === 'none' && sw.r1.sel === '监控' && Math.abs(sw.r1.w - sw.w0) < 2, sw);
  ok('side tabs: 探测 builds the probe panel', sw.r2.probe && sw.r2.np && sw.r2.mon === 'none', sw);
  ok('side tabs: back to 文件', sw.back === '' && sw.probeOff, sw);

  // Side toggle button.
  const tg = await js(`const p=document.querySelector('.pane.on');const btn=p.querySelector('.ctool .r button[title*="文件面板"]');btn.click();await s(400);
    const a={hidden:p.classList.contains('no-sftp'), pressed:btn.getAttribute('aria-pressed')};btn.click();await s(400);
    return {...a, shown:!p.classList.contains('no-sftp'), pressed2:btn.getAttribute('aria-pressed')}`);
  ok('header: side toggle hides / shows panel, aria-pressed follows', tg.hidden && tg.pressed === 'false' && tg.shown && tg.pressed2 === 'true', tg);

  // 录制 toggles to 录制中.
  const rc = await js(`const p=document.querySelector('.pane.on');const btn=[...p.querySelectorAll('.ctool .r button')].find(x=>x.textContent.includes('录制'));btn.click();await s(900);
    const a={t:btn.textContent, dan:btn.classList.contains('dan')};btn.click();await s(900);return {...a, t2:btn.textContent}`);
  ok('header: 录制 -> 录制中 (red) -> 录制', rc.t === '录制中' && rc.dan && rc.t2 === '录制', rc);

  // The terminal's right-click menu holds 粘贴 / 命令历史 / 网络探测 (the design has no 更多 button).
  const mm = await js(`const tw=document.querySelector('.pane.on .term-wrap');const r=tw.getBoundingClientRect();tw.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,cancelable:true,clientX:r.left+100,clientY:r.top+100}));await s(300);const items=[...document.querySelectorAll('.ctxmenu > *')].map(x=>x.textContent);document.body.dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));await s(200);return {items, html: items.length?'' : document.body.lastElementChild?.outerHTML.slice(0,300)}`);
  ok('terminal right-click menu has 粘贴 / 命令历史 / 网络探测', mm.items.some((x) => x.includes('粘贴')) && mm.items.some((x) => x.includes('命令历史')) && mm.items.some((x) => x.includes('网络探测')), mm);

  // Search button opens the in-terminal search.
  const se = await js(`q('.pane.on .ctool .r button[title^="终端内搜索"]').click();await s(300);const on=!!document.querySelector('.pane.on .term-search');document.activeElement?.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await s(200);return {on, off:!document.querySelector('.pane.on .term-search')}`);
  ok('header: search button opens / Esc closes terminal search', se.on && se.off, se);

  // Read-only production connection: red tag + red bar.
  await openConn('prod-01');
  const ro = await js(`const p=document.querySelector('.pane.on');return {nm:p.querySelector('.ctool .nm')?.textContent, tag:p.querySelector('.ctool .tag.t-ro')?.textContent, prod:!!p.querySelector('.ctool .tag.t-prod'), bar:p.querySelector('.ro-bar')?.textContent, order:[...p.children].map(x=>x.className.split(' ')[0])}`);
  ok('read-only prod: 只读 tag + red bar under header', ro.nm === 'prod-01' && ro.tag === '只读' && ro.prod && /生产 · 只读保护已开/.test(ro.bar || '') && ro.order[0] === 'ctool' && ro.order[1] === 'ro-bar', ro);
  await shot('2-ssh-prod-ro');

  await js(`document.querySelector('.title .tools .ibtn').click();await s(500);`);
  await shot('3-ssh-prod-light');
  await js(`document.querySelector('.title .tools .ibtn').click();await s(300);`);

  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.exit(0);
});
