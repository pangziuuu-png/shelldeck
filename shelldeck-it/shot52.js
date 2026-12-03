// Table frames everywhere (user, 2026-11-28): every visible table must have all four outer edges.
// Measures each table's computed outer borders in the real renderer, in several panels.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's52-'));
const s = new Store(tmp); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
a.saveConnection({ id: '', envId: s.data.envs[0].id, name: 'app-01', type: 'ssh', host: '10.0.0.1', port: 22, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'x');
for (const t of ['tail -f /var/log/app.log', 'systemctl status nginx', 'df -h']) s.addHistory({ connId: s.data.connections[0].id, kind: 'shell', text: t });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const out = path.join(__dirname, 'shots52'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 500))); };
// For each visible table: does each outer edge have a visible line (on the table or on the edge cells)?
const EDGES = `return [...document.querySelectorAll('table')].filter(t=>t.offsetParent!==null&&t.rows.length).map(t=>{
  const w=(el,side)=>{const c=getComputedStyle(el);return parseFloat(c['border'+side+'Width'])>0&&c['border'+side+'Style']!=='none'&&c['border'+side+'Color']!=='rgba(0, 0, 0, 0)'};
  const rows=[...t.rows];const first=rows[0],last=rows[rows.length-1];
  // A table that fills a bordered card is framed by the card.
  const box=t.parentElement;const fills=box&&Math.abs(box.clientWidth-t.offsetWidth)<=2&&Math.abs(box.clientHeight-t.offsetHeight)<=2;
  const any=(cells,side)=>w(t,side)||cells.every(c=>w(c,side))||(fills&&w(box,side));
  const lastCells=rows.map(r=>r.cells[r.cells.length-1]).filter(Boolean), firstCells=rows.map(r=>r.cells[0]).filter(Boolean);
  // Right edge also must not be cut off by the container.
  const tr=t.getBoundingClientRect(), pr=(t.closest('.md-pv,.tl-tbl,.card,.mon-wrap,.side,.pane,.tl-work')||t.parentElement).getBoundingClientRect();
  // Every visible line (table + cells, all sides) must share one colour and width.
  const seen=new Set();
  for(const el of [t,...t.querySelectorAll('th,td')]) for(const side of ['Top','Right','Bottom','Left']) if(w(el,side)){const c=getComputedStyle(el);seen.add(c['border'+side+'Color']+' '+Math.round(parseFloat(c['border'+side+'Width'])*100)/100);}
  return {cls:t.className||t.parentElement.className, top:any([...first.cells],'Top'), bottom:any([...last.cells],'Bottom'), left:any(firstCells,'Left'), right:any(lastCells,'Right'), cut: tr.right>pr.right+1 && !/auto|scroll/.test(getComputedStyle(t.parentElement).overflowX), styles:[...seen]};
});`;
async function check(where) {
  const r = await js(EDGES);
  if (!Array.isArray(r) || !r.length) { ok(`${where}: has tables`, false, r); return; }
  for (const t of r) {
    ok(`${where} [${String(t.cls).slice(0, 30)}] all 4 edges, not cut`, t.top && t.bottom && t.left && t.right && !t.cut, t);
    ok(`${where} [${String(t.cls).slice(0, 30)}] one line colour/width`, t.styles.length === 1, t.styles);
  }
  await wait(300);
  fs.writeFileSync(path.join(out, where.replace(/\W+/g, '_') + '.png'), (await win.webContents.capturePage()).toPNG());
}
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  // Markdown: the user's wide table (long Chinese cells)
  const doc = '至少检查并填写以下项目：\n\n| 配置 | 说明 |\n| --- | --- |\n| `AISS_HTTP_PORT` | 对外访问端口，默认 `8088`。 |\n| `AISS_PUBLIC_BASE_URL` | 浏览器、AVS 和回调可访问的 LiteAiss 根地址，包含协议/端口，不附加 `/api`，要求所有终端都能访问到这个地址，否则回调会失败。 |\n| `AISS_ADMIN_ACCOUNT`、`AISS_ADMIN_PASSWORD` | 首次初始化管理员账号和密码；数据库已有管理员时，修改此值不会生效。 |\n';
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(600);q('.tl-it','Markdown').click();await s(400);setv(document.querySelector('.md-ed'), ${JSON.stringify(doc)});await s(400);q('.md-tool .tl-seg span','只看预览').click();await s(400);`);
  const mdInfo = await js(`const t=document.querySelector('.md table');const pv=document.querySelector('.md-pv');return {grid:t.classList.contains('dg'), wrap:getComputedStyle(t.rows[2].cells[1]).whiteSpace, tw:t.getBoundingClientRect().right, pw:pv.getBoundingClientRect().right}`);
  ok('markdown table not turned into a data grid, text wraps, fits', !mdInfo.grid && mdInfo.wrap === 'normal' && mdInfo.tw <= mdInfo.pw, mdInfo);
  await check('markdown');
  // Toolbox tables that are real <table>s: CSV preview uses divs; regex uses divs. Settings has keys-tbl.
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='设置').click();await s(800);q('.set-nav *','快捷键')?.click();await s(500);`);
  const st = await js(`return [...document.querySelectorAll('.rail>.rb')].map(x=>x.title).join('|')`);
  await check('settings');
  // Console templates (a data grid)
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='历史记录').click();await s(800);`);
  const dg = await js(`return document.querySelectorAll('table.dg').length`);
  ok('history uses a data grid', dg > 0, dg);
  await check('history');
  // Monitor panel tables: render the component offscreen with fake data is complex; check CSS directly.
  // Monitor tables: build the real disk-table markup (bar cell included) inside a monitor-like box.
  for (const theme of ['dark', 'light']) {
    const mon = await js(`document.documentElement.setAttribute('data-theme','${theme}');const box=document.createElement('div');box.style.cssText='position:fixed;left:0;top:0;width:380px;background:var(--bg);z-index:99999';
      box.innerHTML='<table class="mon-tbl disk"><thead><tr><th>挂载点</th><th>使用</th><th class="n">剩余</th><th class="n">inode</th></tr></thead><tbody><tr><td class="mono">/</td><td><span class="mon-dbar ok"><i style="width:41%"></i></span>41%</td><td class="n">165 GB</td><td class="n">1%</td></tr><tr><td class="mono">/boot</td><td><span class="mon-dbar ok"><i style="width:17%"></i></span>17%</td><td class="n">379 MB</td><td class="n">1%</td></tr></tbody></table>';
      document.body.appendChild(box);await s(80);
      const t=box.querySelector('table');const seen=new Set();
      for(const el of [t,...t.querySelectorAll('th,td')]) for(const side of ['Top','Right','Bottom','Left']){const c=getComputedStyle(el);if(parseFloat(c['border'+side+'Width'])>0&&c['border'+side+'Style']!=='none')seen.add(c['border'+side+'Color']);}
      const c=getComputedStyle(t);
      // The bar must stay inside its cell.
      const cell=t.rows[1].cells[1].getBoundingClientRect(), bar=t.rows[1].cells[1].querySelector('.mon-dbar').getBoundingClientRect();
      const r={frame:[c.borderLeftWidth,c.borderRightWidth,c.borderTopWidth,c.borderBottomWidth].every(x=>parseFloat(x)>=1), colours:[...seen], barInside: bar.right<=cell.right};
      window.__monbox=box;return r`);
    ok(`monitor disk table (${theme}): frame, one line colour, bar inside cell`, mon.frame && mon.colours.length === 1 && mon.barInside, mon);
    await wait(200);
    const img = (await win.webContents.capturePage());
    const k = img.getSize().width / (await win.webContents.executeJavaScript('window.innerWidth'));
    fs.writeFileSync(path.join(out, `monitor-${theme}.png`), img.crop({ x: 0, y: 0, width: Math.round(380 * k), height: Math.round(110 * k) }).resize({ width: 760, quality: 'best' }).toPNG());
    await js(`window.__monbox.remove();`);
  }
  await js(`document.documentElement.setAttribute('data-theme','dark');`);
  console.log('rail: ' + st);
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
