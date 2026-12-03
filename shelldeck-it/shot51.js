// v0.30 Markdown tool in the real renderer: preview, sanitizing, Excel paste, tidy, exports (real PDF).
const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const iconv = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'iconv-lite'));
app.disableHardwareAcceleration();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's51-'));
const s = new Store(path.join(tmp, 'data')); s.unlock('demo-master');
let win;
const a = new Api(s, (ch, ...x) => win && !win.isDestroyed() && win.webContents.send(ch, ...x));
a.saveProject({ name: 'liteaiss', code: 'LITEAISS' }); s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...x) => { try { return { ok: true, value: await a[m](...x) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy']) ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
let nextPick = null;
ipcMain.handle('tools:pickFile', () => nextPick);
ipcMain.handle('tools:readFile', (_e, p) => ({ name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) }));
const saved = [];
ipcMain.handle('tools:saveText', (_e, name, text) => { const p = path.join(tmp, name); fs.writeFileSync(p, text); saved.push(p); return p; });
// The real PDF path, as in main.ts, but writing into tmp instead of asking.
ipcMain.handle('tools:htmlToPdf', async (_e, name, html) => {
  const out = path.join(tmp, name);
  const w = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, offscreen: true, partition: `md-pdf-${Date.now()}` } });
  const blocked = [];
  try {
    w.webContents.session.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => { blocked.push(d.url); cb({ cancel: true }); });
    await w.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(String(html))}`);
    fs.writeFileSync(out, await w.webContents.printToPDF({ pageSize: 'A4', printBackground: true, margins: { top: 0.6, bottom: 0.6, left: 0.6, right: 0.6 } }));
    saved.push(out); pdfBlocked = blocked;
    return out;
  } finally { w.destroy(); }
});
let pdfBlocked = [];
// Track window.open (links must go to the system browser, not navigate the app).
const opened = [];
const mdFile = path.join(tmp, '部署说明.md');
fs.writeFileSync(mdFile, iconv.encode('# GBK 编码的说明\n\n- 第一步\n', 'gbk'));
const out = path.join(__dirname, 'shots51'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};const txt=(sel)=>[...document.querySelectorAll(sel)].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim());${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
const checks = [];
const ok = (n, c, d) => { checks.push({ n, pass: !!c }); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + JSON.stringify(d).slice(0, 400))); };
app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  win.webContents.setWindowOpenHandler(({ url }) => { opened.push(url); return { action: 'deny' }; });
  let navigated = false;
  win.webContents.on('will-navigate', (e) => { navigated = true; e.preventDefault(); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(600);q('.tl-it','Markdown').click();await s(500);`);
  const p0 = await js(`return {h1: document.querySelector('.md h1')?.textContent, tbl: document.querySelectorAll('.md table tr').length, ck: txt('.md .md-ck').join(''), pre: document.querySelector('.md pre code')?.textContent, stat: txt('.md-tool > .tl-bar .d')[0]}`);
  ok('sample renders: h1, table, task list, code', p0.h1 === '部署说明' && p0.tbl === 3 && p0.ck === '☑☐☐' && p0.pre.includes('systemctl'), p0);
  await shot('1-split');

  // ---- hostile document
  const evil = '# 标题\n\n<script>window.__x=1</script>\n\n<img src=x onerror="window.__y=1">\n\n<iframe src="https://evil.example"></iframe>\n\n[点我](javascript:alert(1))\n\n[外链](https://example.com/a)\n\n![远程图](https://example.com/p.png)\n\n<a href="#" onclick="window.__z=1">a</a>\n\n<form><input name=p></form><style>body{display:none}</style>\n';
  await js(`setv(document.querySelector('.md-ed'), ${JSON.stringify(evil)});await s(500);`);
  const e1 = await js(`return {x: window.__x, y: window.__y, html: document.querySelector('.md').innerHTML, imgs: document.querySelectorAll('.md img').length, note: txt('.md .md-img').length, hidden: getComputedStyle(document.body).display}`);
  ok('sanitized: no script/handlers/iframe/form/style ran or remained', !e1.x && !e1.y && !/<script|onerror|onclick|<iframe|<form|<style|href="javascript:/i.test(e1.html) && e1.hidden !== 'none', e1.html.slice(0, 600));
  ok('remote images not loaded, shown as notes', e1.imgs === 0 && e1.note === 2, e1);
  await js(`q('.md a','外链').click();await s(200);q('.md a','点我')?.click();await s(200);`);
  ok('links: external opens in browser, javascript: does nothing, no navigation', opened.length === 1 && opened[0] === 'https://example.com/a' && !navigated, { opened, navigated });

  // ---- Excel paste
  await js(`const t=document.querySelector('.md-ed');setv(t,'');t.focus();const dt=new DataTransfer();dt.setData('text/plain','环境\\t地址\\t说明\\n生产\\t172.16.28.54\\t只读\\n测试\\t10.255.60.221\\t\\n');t.dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));await s(400);`);
  const p1 = await js(`return {v: document.querySelector('.md-ed').value, banner: txt('.md-tool .tl-warn')[0]||'', rows: document.querySelectorAll('.md table tr').length}`);
  ok('excel paste -> markdown table + banner', p1.v.startsWith('| 环境 | 地址          | 说明 |') && p1.rows === 3 && p1.banner.includes('3 行 × 3 列'), p1);
  await shot('2-paste');
  await js(`q('.md-tool .tl-cp','撤销').click();await s(300);`);
  ok('paste undo restores raw text', (await js(`return document.querySelector('.md-ed').value`)).startsWith('环境\t地址'), null);

  // ---- tidy
  await js(`setv(document.querySelector('.md-ed'),'|环境|地址|说明|\\n|-|-|-|\\n|生产|172.16.28.54|只读|\\n* 备份数据库\\n+ 上传安装包\\n\\n\\n\\n##步骤\\n');await s(200);q('.md-tool button','整理格式').click();await s(400);`);
  const t1 = await js(`return {panel: !!document.querySelector('.md-tidy'), sum: txt('.md-tidy .tl-info')[0]||'', after: [...document.querySelectorAll('.md-cmp')][1]?.textContent}`);
  ok('tidy shows before/after with summary', t1.panel && /表格/.test(t1.sum) && /列表/.test(t1.sum) && t1.after.includes('## 步骤'), t1);
  await shot('3-tidy');
  await js(`q('.md-tidy button','应用').click();await s(300);`);
  const t2 = await js(`return {v: document.querySelector('.md-ed').value, h2: document.querySelector('.md h2')?.textContent}`);
  ok('tidy applied', t2.v.includes('- 上传安装包') && t2.h2 === '步骤', t2);
  await js(`document.querySelector('.md-ed').focus();document.execCommand('undo');await s(300);`);
  ok('tidy undo with Ctrl+Z', (await js(`return document.querySelector('.md-ed').value`)).includes('##步骤'), null);

  // ---- toolbar
  await js(`setv(document.querySelector('.md-ed'),'hello');const t=document.querySelector('.md-ed');t.setSelectionRange(0,5);q('.md-fmt span','B').click();await s(200);`);
  ok('bold button wraps selection', (await js(`return document.querySelector('.md-ed').value`)) === '**hello**', await js(`return document.querySelector('.md-ed').value`));

  // ---- open GBK file
  nextPick = mdFile;
  await js(`q('.md-tool button','打开 .md').click();await s(600);`);
  ok('open GBK .md file', (await js(`return document.querySelector('.md h1')?.textContent`)) === 'GBK 编码的说明', null);

  // ---- exports
  await js(`setv(document.querySelector('.md-ed'), ${JSON.stringify('# 导出测试\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n![远程](https://example.com/x.png)\n')});await s(300);`);
  for (const label of ['导出 .md', '导出 .html', '导出 PDF']) {
    await js(`q('.md-tool button','导出').click();await s(200);q('.ctxmenu .mi','${label}')?.click();await s(${label === '导出 PDF' ? 3000 : 400});`);
  }
  const files = saved.map((p) => path.basename(p));
  ok('exports: .md .html .pdf written', files.some((f) => f.endsWith('.md')) && files.some((f) => f.endsWith('.html')) && files.some((f) => f.endsWith('.pdf')), files);
  const htmlFile = saved.find((p) => p.endsWith('.html'));
  const html = htmlFile && fs.readFileSync(htmlFile, 'utf8');
  ok('html is standalone (style inline, no script)', html && html.includes('<style>') && !/<script/i.test(html) && html.includes('<table>'), html && html.slice(0, 200));
  const pdf = saved.find((p) => p.endsWith('.pdf'));
  ok('pdf is a real PDF', pdf && fs.readFileSync(pdf).subarray(0, 5).toString() === '%PDF-' && fs.statSync(pdf).size > 5000, pdf && fs.statSync(pdf).size);
  ok('pdf render made no network requests that got through', pdfBlocked.every((u) => u.startsWith('https://example.com')), pdfBlocked);

  // ---- draft persistence across reload
  await js(`setv(document.querySelector('.md-ed'),'# 草稿保留测试');await s(700);`);
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2500);[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(600);q('.tl-it','Markdown').click();await s(500);`);
  ok('draft survives restart', (await js(`return document.querySelector('.md-ed').value`)) === '# 草稿保留测试', null);

  // ---- view modes + light theme screenshot with sample
  await js(`setv(document.querySelector('.md-ed'), ${JSON.stringify(fs.readFileSync(path.join(__dirname, '..', 'shelldeck', 'src', 'renderer', 'mdTool.ts'), 'utf8').match(/const SAMPLE = `([\s\S]*?)`;/)[1].replace(/\\`/g, '`'))});await s(300);q('.md-tool .tl-seg span','只看预览').click();await s(300);`);
  ok('preview-only hides editor', (await js(`return getComputedStyle(document.querySelector('.md-ed')).display`)) === 'none', null);
  await js(`q('.md-tool .tl-seg span','左右分栏').click();document.documentElement.setAttribute('data-theme','light');await s(400);`);
  await shot('4-light');
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
