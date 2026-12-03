// 工具箱 → 软件下载 page in the app UI (design/v40-pkgs.html 图 1-3) against a local HTTPS server
// (team-server.mjs) with packages seeded through the admin API. The app talks to it over the
// pinned certificate exactly like production (resources/update.json + server.pem).
const { app, BrowserWindow, ipcMain, shell } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), crypto = require('crypto');
const { spawn } = require('child_process');
app.disableHardwareAcceleration();
const ROOT = path.join(__dirname, '..');
const APP = path.join(ROOT, 'shelldeck', 'dist');
const D = path.join(APP, 'main');
const E2E = path.join(os.tmpdir(), 'sd-e2e');
const PORT = 18971;
setTimeout(() => { console.log('TIMEOUT'); app.exit(1); }, 200000);
const checks = [];
const ok = (n, c, d) => { checks.push(!!c); console.log((c ? 'PASS ' : 'FAIL ') + n + (c ? '' : '  ' + String(JSON.stringify(d)).slice(0, 400))); };
const out = path.join(__dirname, 'shots74'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

app.whenReady().then(async () => {
  const https = require('https');
  const agent = new https.Agent({ ca: fs.readFileSync(path.join(E2E, 'cert.pem')) });
  const call = (method, p, body, token, raw) => new Promise((resolve, reject) => {
    const payload = raw ? body : body ? Buffer.from(JSON.stringify(body)) : null;
    const r = https.request({ host: '127.0.0.1', port: PORT, path: p, method, agent, headers: { ...(payload ? { 'content-type': raw ? 'application/octet-stream' : 'application/json', 'content-length': payload.length } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) } }, (res) => {
      let s = ''; res.on('data', (d) => (s += d)); res.on('end', () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve(j); });
    });
    r.on('error', reject); r.end(payload ?? undefined);
  });
  const srv = spawn('node', [path.join(__dirname, 'team-server.mjs'), String(PORT), path.join(E2E, 'cert.pem'), path.join(E2E, 'key.pem')], { cwd: __dirname });
  await new Promise((r, j) => { let b = ''; srv.stdout.on('data', (d) => { b += d; if (/READY/.test(b)) r(); }); srv.on('exit', (c) => j(new Error(`server exit ${c}`))); });
  const admin = (await call('POST', '/api/v1/auth/login', { username: 'admin', password: 'Admin-pass-123' })).token;
  await call('POST', '/api/v1/admin/users', { username: 'alice', password: 'alice-Pass-1234' }, admin);
  const mk = async (f, versions) => {
    const p = await call('POST', '/api/v1/admin/packages', f, admin);
    for (const [ver, size] of versions) {
      const b = crypto.randomBytes(size);
      const v = await call('POST', `/api/v1/admin/packages/${p.id}/versions`, { version: ver, fileName: `${f.name.replace(/\W+/g, '-')}-${ver}.bin`, size }, admin);
      await call('PUT', `/api/v1/admin/package-versions/${v.id}/chunk?offset=0`, b, admin, true);
      await call('POST', `/api/v1/admin/package-versions/${v.id}/finish`, {}, admin);
    }
    return p;
  };
  const MB = 1048576;
  await mk({ name: 'Wireshark', category: 'pc', archs: ['win'], description: '抓包分析，打开 tcpdump 导出的 .pcap 文件' }, [['4.4.2', 3 * MB]]);
  const np = await mk({ name: 'Notepad++', category: 'pc', archs: ['win'], description: '看日志、改配置' }, [['8.6.9', 400000]]);
  await mk({ name: '7-Zip', category: 'pc', archs: ['win'], description: '解 tar.gz、zip、rar' }, [['24.09', 300000]]);
  await mk({ name: 'openEuler 24.03 常用离线 RPM', category: 'server', archs: ['x86_64', 'aarch64'], description: 'python3、socat、nc、tcpdump、net-tools 等', postCmd: 'cd {dir} && tar -xzf {file}' }, [['2026.11', 6 * MB]]);
  await mk({ name: 'k3s 离线安装包', category: 'server', archs: ['aarch64'], description: 'k3s 二进制 + airgap 镜像 + install.sh' }, [['v1.31.4', 4 * MB]]);
  await mk({ name: 'Docker CE 离线包', category: 'link', url: 'https://download.docker.com/linux/static/stable/', description: '官方静态二进制下载页' }, []);

  // The app, pointed at this server; the vault already holds alice's team login.
  const resDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-s74-res-'));
  fs.mkdirSync(path.join(resDir, 'update'));
  fs.copyFileSync(path.join(E2E, 'cert.pem'), path.join(resDir, 'update', 'server.pem'));
  fs.writeFileSync(path.join(resDir, 'update', 'update.json'), JSON.stringify({ server: `https://127.0.0.1:${PORT}`, certFile: 'server.pem' }));
  Object.defineProperty(process, 'resourcesPath', { value: resDir });
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 's74-'));
  process.env.SHELLDECK_TEST_DATA_DIR = dataDir;
  const { Store } = require(path.join(D, 'store'));
  const { Updater } = require(path.join(D, 'updater'));
  const { TeamClient } = require(path.join(D, 'team'));
  const st = new Store(dataDir); st.unlock('demo-master');
  const { Api } = require(path.join(D, 'api'));
  const a0 = new Api(st, () => {});
  a0.saveProject({ name: '保定交警', code: 'BDJJ' });
  const env = st.data.envs.find((e) => e.kind === 'test');
  a0.saveConnection({ id: '', envId: env.id, name: '172.16.28.58', type: 'ssh', host: '127.0.0.1', port: 2222, username: 'test', jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 }, 'test');
  await new TeamClient(st, new Updater(dataDir, () => {}, false)).login('alice', 'alice-Pass-1234');
  st.save(); st.lock();
  // Load the real main process (it registers every IPC handler and opens the window).
  shell.openPath = async () => ''; shell.showItemInFolder = () => undefined;
  require(path.join(D, 'main.js'));
  await wait(2500);
  const win = BrowserWindow.getAllWindows()[0];
  win.setSize(1440, 880);
  const js = (c) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.trim().startsWith(t)));${c}})()`).catch((e) => 'JSERR ' + e);
  const shot = async (n) => { await wait(500); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
  await js(`const p=document.querySelector('#lkPw');p.value='demo-master';p.dispatchEvent(new Event('input'));document.querySelector('.lock .btn.pri').click();await s(2500);`);
  await js(`[...document.querySelectorAll('.rail .rb')].find(b=>b.title==='工具箱').click();await s(800);q('.tl-it','⇩')?.click();await s(2500);`);
  const page = await js(`const p=document.querySelector('.pkg-tool');return p?{rows:[...p.querySelectorAll('.pkg')].map(r=>r.innerText.replace(/\\s+/g,' ').slice(0,90)),secs:[...p.querySelectorAll('.pkg-sec')].map(x=>x.textContent),src:p.querySelector('.pkg-src')?.textContent,all:p.querySelector('.pkg-bar0 .btn.pri')?.textContent}:document.querySelector('.pane.on')?.innerText?.slice(0,300)`);
  console.log('PAGE', JSON.stringify(page));
  ok('软件下载 lists 6 packages in 3 sections', page && page.rows && page.rows.length === 6 && page.secs.length === 3, page);
  ok('source line shows the server', page && /127\.0\.0\.1:18971/.test(page.src || ''), page && page.src);
  ok('全部下载 offers the 5 file packages', page && /未下载 5 个/.test(page.all || ''), page && page.all);
  await shot('1-list');
  // Download Wireshark; progress then 已下载.
  await js(`const r=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('Wireshark'));[...r.querySelectorAll('button')].find(b=>b.textContent.includes('下载')).click();
    for(let i=0;i<40;i++){const t=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('Wireshark'))?.innerText||'';if(/已下载/.test(t))break;await s(250);}`);
  const w = await js(`return [...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('Wireshark')).innerText.replace(/\\s+/g,' ')`);
  ok('Wireshark downloaded: 已下载 + 打开位置 / 安装', /已下载/.test(w) && /打开位置/.test(w) && /安装/.test(w), w);
  // A newer Notepad++ appears on the server after downloading the old one -> 有新版本.
  await js(`const r=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('Notepad'));[...r.querySelectorAll('button')].find(b=>b.textContent.includes('下载')).click();await s(2500);`);
  const nb = crypto.randomBytes(420000);
  const nv = await call('POST', `/api/v1/admin/packages/${np.id}/versions`, { version: '8.7.4', fileName: 'Notepad-8.7.4.bin', size: nb.length }, admin);
  await call('PUT', `/api/v1/admin/package-versions/${nv.id}/chunk?offset=0`, nb, admin, true);
  await call('POST', `/api/v1/admin/package-versions/${nv.id}/finish`, {}, admin);
  await js(`q('.pkg-tool .tl-head button','')?.click();[...document.querySelectorAll('.pkg-tool .tl-head button')].pop().click();await s(2000);`);
  const n2 = await js(`return [...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('Notepad')).innerText.replace(/\\s+/g,' ')`);
  ok('newer server version -> 有新版本 · 本机 8.6.9 + 更新 button', /有新版本/.test(n2) && /本机 8\.6\.9/.test(n2) && /更新/.test(n2), n2);
  await shot('2-states');
  // 传到服务器 dialog for a server package (download it first).
  await js(`const r=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('openEuler'));[...r.querySelectorAll('button')].find(b=>b.textContent.includes('下载')).click();
    for(let i=0;i<60;i++){const t=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('openEuler'))?.innerText||'';if(/传到服务器/.test(t))break;await s(250);}
    const r2=[...document.querySelectorAll('.pkg')].find(x=>x.innerText.includes('openEuler'));[...r2.querySelectorAll('button')].find(b=>b.textContent.includes('传到服务器')).click();await s(800);`);
  const dlg = await js(`const m=document.querySelector('.mask');return m?{t:m.innerText.slice(0,400),cmd:m.querySelector('.pkg-cmd')?.textContent,sel:m.querySelector('select')?.selectedOptions[0]?.textContent}:null`);
  ok('传到服务器 dialog: SSH picker, target dir, optional command shown (unticked)', dlg && /SSH 连接/.test(dlg.t) && /^cd \/home\/\S* && tar -xzf openEuler/.test(dlg.cmd || '') && /172\.16\.28\.58/.test(dlg.sel || ''), dlg);
  await shot('3-to-server');
  await js(`const m=document.querySelector('.mask');const d=m.querySelector('input.in.mono');d.value='/home/pkgs';d.dispatchEvent(new Event('input'));[...m.querySelectorAll('button')].find(b=>b.textContent.includes('开始上传')).click();
    for(let i=0;i<60&&document.querySelector('.mask');i++)await s(250);`);
  const tt = await js(`return [...document.querySelectorAll('.toast')].map(t=>t.textContent).join('|')`);
  ok('upload to the SSH server: SHA-256 consistent toast', /已上传到 \/home\/pkgs\/.*SHA-256 一致/.test(tt), tt);
  const upped = path.join(ROOT, 'shelldeck-it', 'sftp-root', 'home', 'pkgs');
  ok('file is on the server', fs.existsSync(upped) && fs.readdirSync(upped).some((f) => /openEuler/.test(f)), fs.existsSync(upped) ? fs.readdirSync(upped) : 'missing');
  await shot('4-done');
  console.log(`DONE ${checks.filter(Boolean).length}/${checks.length}`);
  srv.kill();
  app.exit(0);
});
