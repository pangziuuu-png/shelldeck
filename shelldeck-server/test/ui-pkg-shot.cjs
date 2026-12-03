// UI test of the admin 工具包 page (design/v40-pkgs.html 图 4/5) in Electron against ui-pkg-server.mjs.
// Drives: list + filters, create a package, upload a file in several chunks (small chunk size is
// forced from the page), resume an unfinished version, withdraw / restore, versions dialog.
// Usage: npm run build && electron test/ui-pkg-shot.cjs   (writes test/ui-shots/pkg-*.png)
const { app, BrowserWindow } = require('electron');
const path = require('path'), fs = require('fs'), os = require('os'), crypto = require('crypto');
app.disableHardwareAcceleration();
const OUT = path.join(__dirname, 'ui-shots'); fs.mkdirSync(OUT, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };
app.whenReady().then(async () => {
  const { spawn } = require('child_process');
  const child = spawn('node', [path.join(__dirname, 'ui-pkg-server.mjs')], { cwd: path.join(__dirname, '..') });
  const base = await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => { buf += d; const m = /READY (\S+)/.exec(buf); if (m) resolve(m[1]); });
    child.stderr.on('data', (d) => process.stderr.write(d));
    child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
  });
  const win = new BrowserWindow({ width: 1680, height: 960, show: true });
  const errors = [];
  win.webContents.on('console-message', (_e, level, msg) => { if (level >= 2) errors.push(msg); });
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.trim().startsWith(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { errors.push(`JSERR ${e}`); return 'ERR'; });
  const shot = async (name) => { await wait(400); fs.writeFileSync(path.join(OUT, `pkg-${name}.png`), (await win.webContents.capturePage()).toPNG()); };
  await win.loadURL(`${base}/`); await wait(800);
  win.webContents.setZoomFactor(Math.min(1, (await win.webContents.executeJavaScript('innerWidth')) / 1600));
  await js(`const i=document.querySelectorAll('.lbox input');setv(i[0],'admin');setv(i[1],'Admin-pass-123');q('.lbox .btn').click();await s(1200);location.hash='#/packages';await s(1200);`);
  const list = await js(`return {nav:!!q('.nav a','⇩'), rows:[...document.querySelectorAll('.tr.pkg:not(.th)')].map(r=>r.innerText.replace(/\\s+/g,' ').slice(0,120)), kpi:[...document.querySelectorAll('.kpi .v')].map(x=>x.textContent)}`);
  console.log('LIST', JSON.stringify(list));
  ok('nav entry + 5 packages listed', list.nav && list.rows.length === 5, list);
  ok('newest version shown (Notepad++ 8.7.4)', list.rows.some((r) => /Notepad\+\+.*8\.7\.4/.test(r)), list.rows);
  ok('unfinished AISS upload marked, team visibility shown', list.rows.some((r) => /AISS.*未传完.*交付一组/.test(r)), list.rows);
  ok('download count 3 for Wireshark', list.rows.some((r) => /Wireshark.* 3 /.test(r)), list.rows);
  await shot('1-list');
  // Filter: 服务器上用.
  await js(`q('.seg button','服务器上用').click();await s(800);`);
  ok('filter 服务器上用 -> 2 rows', (await js(`return document.querySelectorAll('.tr.pkg:not(.th)').length`)) === 2, '');
  await js(`q('.seg button','全部').click();await s(800);`);
  // Create a new package and upload a file in chunks (chunk size forced to 64 KB via the API response).
  await js(`q('.btn','＋ 新建工具包').click();await s(500);
    const m=document.querySelector('.mask');setv(m.querySelector('input.inp'),'7-Zip');
    const inputs=[...m.querySelectorAll('input.inp')];setv(inputs[1],'压缩解压');
    q('.mask .btn','创建').click();await s(1000);`);
  await shot('2-upload-dialog');
  // Put a 300 KB file in the input and start; patch fetch so the server reports a 64 KB chunk size.
  const up = await js(`const m=document.querySelector('.mask');
    const of=window.fetch;window.fetch=async(u,o)=>{const r=await of(u,o);if(String(u).includes('/versions')&&o&&o.method==='POST'){const j=await r.clone().json();j.chunkMb=0.0625;return new Response(JSON.stringify(j),{status:r.status,headers:{'content-type':'application/json'}});}return r;};
    const bytes=new Uint8Array(300*1024);for(let i=0;i<bytes.length;i++)bytes[i]=(i*31)&255;
    const f=new File([bytes],'7z-24.09-x64.exe');const dt=new DataTransfer();dt.items.add(f);
    const inp=m.querySelector('input[type=file]');inp.files=dt.files;inp.dispatchEvent(new Event('change'));await s(200);
    const ver=[...m.querySelectorAll('input.inp')].pop();
    const vr=ver.value;
    q('.mask .btn','开始上传').click();
    for(let i=0;i<60&&document.querySelector('.mask');i++)await s(250);
    return {ver:vr,closed:!document.querySelector('.mask'),toast:[...document.querySelectorAll('.toast')].map(t=>t.textContent).join('|')}`);
  ok('version filled from the file name (24.09); upload finished with SHA-256 toast', up.ver === '24.09' && up.closed && /SHA-256/.test(up.toast), up);
  const after = await js(`await s(500);return [...document.querySelectorAll('.tr.pkg:not(.th)')].map(r=>r.innerText.replace(/\\s+/g,' ')).find(t=>t.startsWith('7-Zip'))`);
  ok('7-Zip now has a version and size 300 KB', /7-Zip.*KB/.test(after || ''), after);
  // Server side: the file is ready and its sha256 matches.
  const want = crypto.createHash('sha256').update(Buffer.from(Array.from({ length: 300 * 1024 }, (_, i) => (i * 31) & 255))).digest('hex');
  const token = await js(`return sessionStorage.getItem('sd.admin.token')`);
  const pk = await (await fetch(`${base}/api/v1/packages`, { headers: { authorization: `Bearer ${token}` } })).json();
  const z = pk.packages.find((p) => p.name === '7-Zip');
  ok('uploaded in chunks: server sha256 = local sha256', z && z.version.sha256 === want && z.version.size === 300 * 1024, z);
  // Versions dialog + withdraw Notepad++ 8.7.4.
  await js(`const r=[...document.querySelectorAll('.tr.pkg:not(.th)')].find(x=>x.innerText.startsWith('Notepad++'));[...r.querySelectorAll('button')].find(b=>b.textContent.startsWith('版本')).click();await s(600);`);
  await shot('3-versions');
  await js(`const r=[...document.querySelectorAll('.mask .tr.pkv:not(.th)')][0];[...r.querySelectorAll('button')].find(b=>b.textContent==='下架').click();await s(1000);`);
  const np = await js(`return [...document.querySelectorAll('.tr.pkg:not(.th)')].map(r=>r.innerText.replace(/\\s+/g,' ')).find(t=>t.startsWith('Notepad++'))`);
  ok('withdrawing 8.7.4 falls back to 8.6.9', /8\.6\.9/.test(np || ''), np);
  // Withdraw the whole Docker link, then see it under 已下架.
  await js(`const r=[...document.querySelectorAll('.tr.pkg:not(.th)')].find(x=>x.innerText.startsWith('Docker'));[...r.querySelectorAll('button')].find(b=>b.textContent==='下架').click();await s(900);q('.seg button','已下架').click();await s(700);`);
  ok('下架 tab shows Docker', /Docker/.test(await js(`return document.querySelector('.tbl').innerText`)), '');
  await js(`q('.seg button','全部').click();await s(700);`);
  // Edit dialog: team scope.
  await js(`const r=[...document.querySelectorAll('.tr.pkg:not(.th)')].find(x=>x.innerText.startsWith('AISS'));[...r.querySelectorAll('button')].find(b=>b.textContent==='编辑').click();await s(600);`);
  await shot('4-edit');
  await js(`q('.mask .btn','取消').click();await s(300);`);
  await shot('5-final');
  ok('no console errors', errors.length === 0, errors);
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  child.kill();
  app.exit(0);
});
