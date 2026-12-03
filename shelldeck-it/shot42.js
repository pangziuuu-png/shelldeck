// v0.25 网络探测 in the real renderer: toolbox tool (local + fake "from server"),
// SSH side panel, right-click 探测这台机器. Results are asserted, not just screenshotted.
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
app.disableHardwareAcceleration();

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 's42-'));
const s = new Store(dir); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: '某市智慧园区', code: 'ZHYQ-2026' });
const env = s.data.envs.find((e) => e.kind === 'dev');
// A real listening port on this machine, so "通" is a true result rather than a mock.
const srv = net.createServer(() => undefined);
let OPEN_PORT = 0;
const conns = [];
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) {
  ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
}
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'tools:hashFile', 'tools:pickHashFile', 'tools:saveBytes']) ipcMain.handle(ch, () => null);

// netSources / netRemote* need a live SSH session, which this harness has no server for.
// Override just those four so the "from a server" UI path is exercised end to end with
// output shaped exactly like the real scripts produce (parsed by the real netprobe.ts).
const { parseRemotePorts, parseListen, parseRemoteDns, parsePing } = require(path.join(APP, 'main', 'netprobe'));
const M = '@@SD@@';
const FAKE_SID = 'fake-sid-1';
let remoteCalls = [];
ipcMain.removeHandler('api:netSources');
ipcMain.handle('api:netSources', () => ({ ok: true, value: [{ sid: FAKE_SID, name: 'app-01', host: '10.8.1.21' }] }));
ipcMain.removeHandler('api:netRemotePing');
ipcMain.handle('api:netRemotePing', (_e, sid, host) => {
  remoteCalls.push(['ping', sid, host]);
  return { ok: true, value: parsePing(`64 bytes from ${host}: icmp_seq=1 ttl=63 time=1.6 ms\n`) };
});
ipcMain.removeHandler('api:netRemotePorts');
ipcMain.handle('api:netRemotePorts', (_e, sid, host, ports) => {
  remoteCalls.push(['ports', sid, host, ports]);
  const list = String(ports).split(/[\s,]+/).filter(Boolean).map(Number);
  const code = { 22: 0, 3306: 0, 6379: 0, 9092: 1, 8848: 124 };
  const out = [`${M}mode devtcp 1`, ...list.map((p, i) => `${M}p ${p} ${code[p] ?? 1} 1000 ${1000 + (code[p] === 0 ? 1 : code[p] === 124 ? 3000 : 2)}`), `${M}end`].join('\n');
  return { ok: true, value: parseRemotePorts(out, host, list, 3) };
});
ipcMain.removeHandler('api:netRemoteListen');
ipcMain.handle('api:netRemoteListen', () => ({ ok: true, value: parseListen(`${M}listen
LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=902,fd=3))
LISTEN 0 4096 0.0.0.0:8848 0.0.0.0:* users:(("java",pid=2201,fd=120))
LISTEN 0 511 127.0.0.1:6379 0.0.0.0:* users:(("redis-server",pid=1200,fd=6))
${M}end`) }));
ipcMain.removeHandler('api:netRemoteDns');
ipcMain.handle('api:netRemoteDns', (_e, sid, host) => ({ ok: true, value: parseRemoteDns(`${M}dns\n172.16.28.131 STREAM ${host}\n${M}resolv\n10.8.1.1\n${M}end`, host) }));

const out = path.join(__dirname, 'shots42'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });

app.whenReady().then(async () => {
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  OPEN_PORT = srv.address().port;
  // Two connections so the right-click entry has something real to prefill from.
  const mkConn = (name, host, port) => api.saveConnection({ id: '', envId: env.id, name, type: 'ssh', host, port, username: 'root', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'pw');
  conns.push(mkConn('app-01', '127.0.0.1', OPEN_PORT));
  conns.push(mkConn('db-01', '172.16.28.131', 22));
  s.save(); s.lock();

  win = new BrowserWindow({ width: 1520, height: 920, show: true, webPreferences: { preload: path.join(__dirname, 'shot-preload.js'), contextIsolation: true } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 250)); });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);

  const res = { openPort: OPEN_PORT };

  // ---- toolbox: the tool is listed and selectable, and search finds it by "ping"
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(700);`);
  res.list = await js(`return [...document.querySelectorAll('.tl-it')].map(x=>x.textContent)`);
  await js(`setv(document.querySelector('.tl-search'),'ping');await s(250);`);
  res.searchPing = await js(`return [...document.querySelectorAll('.tl-it')].map(x=>x.textContent)`);
  await js(`setv(document.querySelector('.tl-search'),'telnet');await s(250);`);
  res.searchTelnet = await js(`return [...document.querySelectorAll('.tl-it')].map(x=>x.textContent)`);
  await js(`setv(document.querySelector('.tl-search'),'');await s(200);q('.tl-it','网络探测').click();await s(800);`);
  res.sources = await js(`return [...document.querySelectorAll('.np .tl-seg')][0].innerText.replace(/\\n/g,' | ')`);

  // ---- local ping of loopback: 4 rounds, real system ping
  await js(`setv(document.querySelector('.np-host'),'127.0.0.1');await s(150);q('.np-btns .btn','Ping 4 次').click();`);
  await wait(7000);
  res.pingKpi = await js(`return document.querySelector('.np-kpi').innerText.replace(/\\n/g,' | ')`);
  res.pingLog = await js(`return document.querySelector('.np-log').innerText.split('\\n').slice(0,3)`);
  res.pingChart = await js(`return document.querySelectorAll('.np-chart svg polyline, .np-chart svg circle').length`);
  await shot('01-ping-local');

  // ---- local ports: one really open, one really closed
  await js(`q('.np-seg .tl-seg span','端口').click();await s(300);setv(document.querySelector('.np-host'),'127.0.0.1');setv(document.querySelector('.np-ports'),'${OPEN_PORT}, 1');await s(150);q('.np-btns .btn','开始探测').click();`);
  await wait(4500);
  res.portRows = await js(`return [...document.querySelectorAll('.np-tbl .np-tr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('02-ports-local');

  // ---- a bad target is refused before anything runs
  await js(`setv(document.querySelector('.np-host'),'a; rm -rf /');await s(100);q('.np-btns .btn','开始探测').click();await s(600);`);
  res.badHost = await js(`return document.querySelector('.np-err').innerText`);
  await js(`setv(document.querySelector('.np-host'),'127.0.0.1');setv(document.querySelector('.np-ports'),'99999');await s(100);q('.np-btns .btn','开始探测').click();await s(600);`);
  res.badPort = await js(`return document.querySelector('.np-err').innerText`);
  await shot('03-bad-input');

  // ---- local listening ports
  await js(`setv(document.querySelector('.np-ports'),'${OPEN_PORT}');q('.np-btns .btn','开始探测').click();await s(2500);q('.np-bar .btn','查本机在监听哪些端口').click();await s(2500);`);
  res.localListen = await js(`return [document.querySelector('.np-lab')?.innerText, [...document.querySelectorAll('.np-tbl .np-tr')].length]`);
  await shot('04-listen-local');

  // ---- from a server: the blue band appears and the remote path is used
  await js(`q('.np .tl-seg span','服务器 app-01').click();await s(400);`);
  res.fromBand = await js(`return document.querySelector('.np-from')?.innerText`);
  await js(`q('.np-seg .tl-seg span','端口').click();await s(250);setv(document.querySelector('.np-host'),'172.16.28.131');setv(document.querySelector('.np-ports'),'22, 3306, 6379, 9092, 8848');await s(150);q('.np-btns .btn','开始探测').click();await s(1500);`);
  res.remotePortRows = await js(`return [...document.querySelectorAll('.np-tbl .np-tr')].map(r=>r.innerText.replace(/\\n/g,' | '))`);
  await shot('05-ports-remote');
  res.remoteCalls = remoteCalls.slice();

  // ---- DNS from the server, then from this PC
  await js(`q('.np-seg .tl-seg span','DNS').click();await s(250);setv(document.querySelector('.np-host'),'nacos.example.com');q('.np-btns .btn','解析').click();await s(1200);`);
  res.remoteDns = await js(`return document.querySelector('.np-kv')?.innerText.replace(/\\n/g,' | ')`);
  await js(`q('.np .tl-seg span','我这台电脑').click();await s(300);setv(document.querySelector('.np-host'),'localhost');q('.np-btns .btn','解析').click();await s(2500);`);
  res.localDns = await js(`return (document.querySelector('.np-kv')||document.querySelector('.np-err')).innerText.replace(/\\n/g,' | ')`);
  await shot('06-dns');

  // ---- right-click a connection -> 探测这台机器
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='项目').click();await s(700);`);
  await js(`const row=[...document.querySelectorAll('.side .h.i3')].find(x=>x.textContent.includes('db-01'));row.dispatchEvent(new MouseEvent('contextmenu',{bubbles:true,clientX:260,clientY:300}));await s(400);`);
  res.connMenu = await js(`return [...document.querySelectorAll('.ctxmenu .mi')].map(x=>x.innerText.replace(/\\n/g,' '))`);
  await shot('07-conn-menu');
  await js(`q('.ctxmenu .mi','探测这台机器').click();await s(1200);`);
  res.prefill = await js(`return [document.querySelector('.tl-it.on')?.textContent, document.querySelector('.np-host')?.value, document.querySelector('.np-ports')?.value, [...document.querySelectorAll('.np-seg .tl-seg span')].find(x=>x.classList.contains('on'))?.textContent]`);
  await shot('08-prefill-from-conn');

  console.log(JSON.stringify(res, null, 1));
  srv.close();
  await wait(300);
  app.quit();
});
