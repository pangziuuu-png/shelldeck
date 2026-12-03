// v0.28 toolbox batch 2 in the real renderer: 编码转换, JSON⇄XML, CSV→SQL, 正则, 证书解析.
// Uses the app's real preload; tools:* handlers are the same code as main.ts (compiled modules).
const { app, BrowserWindow, ipcMain } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const { repairMojibake } = require(path.join(APP, 'main', 'tools2'));
const { parseCertificates } = require(path.join(APP, 'main', 'certparse'));
const iconv = require(path.join(__dirname, '..', 'shelldeck', 'node_modules', 'iconv-lite'));
app.disableHardwareAcceleration();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 's48-'));
const s = new Store(path.join(tmp, 'data')); s.unlock('demo-master');
let win;
const api = new Api(s, (ch, ...a) => win && !win.isDestroyed() && win.webContents.send(ch, ...a));
api.saveProject({ name: 'liteaiss', code: 'LITEAISS' });
s.save(); s.lock();
for (const m of Object.getOwnPropertyNames(Api.prototype).filter((x) => x !== 'constructor')) ipcMain.handle('api:' + m, async (_e, ...a) => { try { return { ok: true, value: await api[m](...a) }; } catch (e) { return { ok: false, error: e.message }; } });
for (const ch of ['dlg:openFiles', 'dlg:openText', 'dlg:saveDir', 'diag', 'os:openLocal', 'os:showItem', 'bg:read', 'bg:pick', 'bg:clear', 'update:info', 'update:busy', 'tools:hashFile', 'tools:pickHashFile', 'tools:saveBytes'])
  ipcMain.handle(ch, () => null);
for (const m of ['status', 'login', 'logout', 'overview', 'localState', 'share', 'download', 'preview', 'sync', 'detach']) ipcMain.handle('team:' + m, () => ({ ok: true, value: { loggedIn: false } }));
const iconvEnc = (t, enc) => Uint8Array.from(iconv.encode(t, enc === 'utf-16le' ? 'utf16le' : enc));
ipcMain.handle('tools:repair', (_e, t) => repairMojibake(String(t), iconvEnc));
ipcMain.handle('tools:encode', (_e, t, enc) => iconvEnc(String(t), enc));
ipcMain.handle('tools:parseCert', (_e, input) => { try { return { ok: true, value: parseCertificates(input) }; } catch (e) { return { ok: false, error: e.message }; } });
let nextPick = null;
ipcMain.handle('tools:pickFile', () => nextPick);
ipcMain.handle('tools:readFile', (_e, p) => ({ name: path.basename(p), path: p, bytes: new Uint8Array(fs.readFileSync(p)) }));
const saved = [];
ipcMain.handle('tools:saveText', (_e, name, text, enc, bom) => { const p = path.join(tmp, name); const b = iconvEnc(text, enc || 'utf-8'); fs.writeFileSync(p, bom ? Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), b]) : b); saved.push({ name, bom: !!bom, len: text.length }); return p; });

// Fixture files (in the temp dir, never the Desktop).
const gbkCsv = path.join(tmp, '设备清单.csv');
fs.writeFileSync(gbkCsv, iconv.encode('device_id,name,port,online_at\r\nC-0091,东门 1 号枪机,554,2026-11-27 09:00:00\r\nC-0092,O\'Neil 测试机,554,\r\n', 'gbk'));
const certFile = path.join(__dirname, '..', 'shelldeck', 'src', 'main', 'tests', 'fixtures', 'certs2', 'sm2-chain.pem');
const p7b = path.join(__dirname, '..', 'shelldeck', 'src', 'main', 'tests', 'fixtures', 'certs2', 'sm2-chain.p7b');

const out = path.join(__dirname, 'shots48'); fs.mkdirSync(out, { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const shot = async (n) => { await wait(400); fs.writeFileSync(path.join(out, n + '.png'), (await win.webContents.capturePage()).toPNG()); };
const js = (code) => win.webContents.executeJavaScript(`(async()=>{const s=ms=>new Promise(r=>setTimeout(r,ms));const q=(sel,t)=>[...document.querySelectorAll(sel)].find(x=>x.offsetParent!==null&&(!t||x.textContent.includes(t)));const setv=(el,v)=>{el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}))};const txt=(sel)=>[...document.querySelectorAll(sel)].filter(x=>x.offsetParent!==null).map(x=>x.textContent.trim());${code}})()`).catch((e) => { console.log('JSERR ' + String(e).slice(0, 300)); return 'ERR'; });
const tool = (name) => js(`q('.tl-it','${name}').click();await s(400);`);
const checks = [];
const ok = (name, cond, detail) => { checks.push({ name, pass: !!cond, detail }); console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  ' + JSON.stringify(detail).slice(0, 300))); };

app.whenReady().then(async () => {
  win = new BrowserWindow({ width: 1500, height: 900, show: true, webPreferences: { preload: path.join(APP, 'main', 'preload.js'), contextIsolation: true, sandbox: false } });
  win.webContents.on('console-message', (_e, l, m) => { if (l >= 2) console.log('CONSOLE ' + m.slice(0, 200)); });
  await win.webContents.session.clearStorageData({ storages: ['localstorage'] });
  await win.loadFile(path.join(APP, 'renderer', 'index.html')); await wait(800);
  await js(`localStorage.clear();const pw=document.querySelector('.lock input');if(pw){pw.value='demo-master';document.querySelector('.lock .btn.pri').click();}await s(2200);`);
  await js(`[...document.querySelectorAll('.rail>.rb')].find(x=>x.title==='工具箱').click();await s(700);`);

  const list = await js(`return [...document.querySelectorAll('.tl-g, .tl-it')].map(x=>(x.classList.contains('tl-g')?'#':'')+x.textContent)`);
  ok('list has 5 new tools with 新 badge', ['JSON ⇄ XML新', '正则测试新', 'GBK / 编码转换新', '证书解析新', 'CSV → SQL新'].every((n) => list.some((x) => x.endsWith(n))) && list.includes('#证书'), list);

  // ---- 编码转换
  await tool('GBK');
  const garbled = iconv.decode(Buffer.from('数据库连接失败：密码错误', 'utf8'), 'gbk');
  await js(`setv(document.querySelector('.tl-work textarea'), ${JSON.stringify(garbled)});await s(500);`);
  const fix = await js(`return txt('.tl-work .tl-tr').slice(0,3)`);
  ok('gbk: mojibake repaired, top row best', /UTF-8 的内容被当成 GBK 显示了最可能数据库连接失败：密码错误/.test(fix[1]), fix);
  await shot('1-gbk-fix');
  await js(`q('.tl-work .tl-seg span','文字 → 字节').click();await s(200);setv(document.querySelector('.tl-work textarea'),'你好');await s(400);`);
  const encOut = await js(`return document.querySelector('.tl-work pre.tl-code').textContent`);
  ok('gbk: 你好 -> GBK bytes c4 e3 ba c3', encOut === 'c4 e3 ba c3', encOut);
  await js(`q('.tl-work .tl-seg span','UTF-8').click();await s(400);`);
  const encU = await js(`return document.querySelector('.tl-work pre.tl-code').textContent`);
  ok('gbk: UTF-8 bytes e4 bd a0 e5 a5 bd', encU === 'e4 bd a0 e5 a5 bd', encU);
  await js(`q('.tl-work .tl-seg span','字节 → 文字').click();await s(200);setv(document.querySelector('.tl-work textarea'),'0xC4,0xE3,0xBA,0xC3');await s(400);`);
  const dec = await js(`return txt('.tl-work .tl-tr')`);
  ok('gbk: hex decoded as GBK = 你好', dec.some((r) => r.startsWith('GBK') && r.includes('你好')), dec);
  // whole file
  nextPick = gbkCsv;
  await js(`q('.tl-work .tl-seg span','乱码还原').click();await s(200);q('.tl-work button','选择文件').click();await s(600);`);
  const fb = await js(`return [document.querySelector('.tl-filebox')?.textContent, document.querySelector('.tl-filebox select')?.value]`);
  ok('gbk: GBK csv file detected', fb[1] === 'gb18030' && fb[0].includes('东门 1 号枪机'), fb);
  await shot('2-gbk-file');
  await js(`q('.tl-filebox button','带 BOM').click();await s(500);`);
  const sv = saved.at(-1);
  const svBytes = sv && fs.readFileSync(path.join(tmp, sv.name));
  ok('gbk: saved as UTF-8 with BOM', sv && sv.bom && svBytes[0] === 0xef && svBytes.toString('utf8').includes('东门 1 号枪机'), sv);

  // ---- JSON ⇄ XML
  await tool('JSON ⇄ XML');
  const xml = '<soap:Envelope>\n  <Response code="0">\n    <device id="C-0091">东门 1 号枪机</device>\n    <device id="C-0092">东门 2 号球机</device>\n    <total>2</total>\n  </Response>\n</soap:Envelope>';
  await js(`setv(document.querySelector('.tl-pane textarea'), ${JSON.stringify(xml)});await s(400);`);
  const xj = await js(`return JSON.parse(document.querySelector('.tl-out pre').textContent)`);
  ok('xml->json: attrs @, repeated nodes array', xj?.Envelope?.Response?.['@code'] === '0' && xj.Envelope.Response.device.length === 2 && xj.Envelope.Response.device[0]['#text'] === '东门 1 号枪机', xj);
  await shot('3-xml');
  await js(`q('.tl-work button','结果放回输入').click();await s(400);`);
  const jx = await js(`return [document.querySelector('.tl-out pre').textContent, txt('.tl-work .tl-bar>.tl-seg .on')]`);
  ok('swap: JSON -> XML round trip, direction switched', jx[0].includes('<device id="C-0092">东门 2 号球机</device>') && jx[1][0] === 'JSON → XML', jx);
  await js(`q('.tl-work .tl-seg span','XML → JSON').click();setv(document.querySelector('.tl-pane textarea'),'<a><b></a>');await s(300);`);
  const xe = await js(`return document.querySelector('.tl-pane .tl-st').textContent`);
  ok('xml error shows line/col', /第 1 行第 \d+ 列/.test(xe), xe);
  await js(`setv(document.querySelector('.tl-pane textarea'),'<!DOCTYPE a [<!ENTITY x SYSTEM "file:///etc/passwd">]><a>&x;</a>');await s(300);`);
  const xxe = await js(`return document.querySelector('.tl-pane .tl-st').textContent`);
  ok('xml: DOCTYPE/XXE rejected', xxe.startsWith('✕'), xxe);

  // ---- CSV -> SQL
  await tool('CSV → SQL');
  nextPick = gbkCsv;
  await js(`q('.tl-work button','选择文件').click();await s(700);`);
  const sql1 = await js(`return [document.querySelector('.tl-sql').textContent, txt('.tl-work .tl-tr.th')[0], document.querySelector('.tl-work input.in.mono').value, txt('.tl-work .tl-bar .tl-st')[0]]`);
  ok('csv: GBK file -> MySQL INSERT, quote escaped, empty -> NULL', sql1[0].includes("('C-0092', 'O''Neil 测试机', 554, NULL)") && sql1[0].startsWith('INSERT INTO `'), sql1);
  ok('csv: types guessed (port=整数, online_at=时间)', /port\s*整数/.test(await js(`return [...document.querySelectorAll('.tl-csv .tl-th>span')].map(x=>x.querySelector('.mono').textContent+' '+x.querySelector('select').selectedOptions[0].textContent).join('|')`)), sql1[1]);
  await shot('4-csv');
  await js(`q('.tl-work .tl-seg span','达梦 / Oracle').click();await s(300);`);
  const sqlO = await js(`return document.querySelector('.tl-sql').textContent`);
  ok('csv: oracle one row per insert + TO_TIMESTAMP', sqlO.split('INSERT INTO').length === 3 && sqlO.includes("TO_TIMESTAMP('2026-11-27 09:00:00'"), sqlO);
  await js(`q('.tl-work .tl-seg span','UPDATE').click();await s(300);`);
  const sqlU = await js(`return document.querySelector('.tl-sql').textContent`);
  ok('csv: update by first column', /UPDATE "[^"]+" SET "name" = 'O''Neil 测试机'.* WHERE "device_id" = 'C-0092';/.test(sqlU), sqlU);
  await js(`q('.tl-work .tl-seg span','MySQL').click();q('.tl-work .tl-seg span','INSERT + 建表').click();await s(300);q('.tl-work button','另存为 .sql').click();await s(400);`);
  ok('csv: save .sql', saved.at(-1)?.name?.endsWith('.sql'), saved.at(-1));

  // ---- 正则
  await tool('正则测试');
  const log = '2026-11-27 09:13:02 ERROR connect timeout to 10.8.1.30:3306\n2026-11-27 09:13:05 INFO  retry 1/5\n2026-11-27 09:13:08 WARN slow response from 10.8.1.31 (2310ms)';
  await js(`setv(document.querySelector('.tl-rx-ta'), ${JSON.stringify(log)});setv(document.querySelector('.tl-rx'), ${JSON.stringify('(\\d{4}-\\d{2}-\\d{2} [\\d:]+) (ERROR|WARN) .*?(\\d+\\.\\d+\\.\\d+\\.\\d+)')});await s(300);setv(q('.tl-work input','替换为')||[...document.querySelectorAll('.tl-work input.in.mono')].at(-1),'$2 $3');await s(300);`);
  const rx = await js(`return [txt('.tl-work .tl-lab .tl-st')[0], txt('.tl-work .tl-tr').slice(1), document.querySelectorAll('.tl-rx-hl mark').length, [...document.querySelectorAll('.tl-work pre.tl-code')].at(-1)?.textContent]`);
  ok('regex: 2 matches, groups in table, highlighted', rx[0] === '✓ 2 处匹配' && rx[1][0].includes('ERROR') && rx[1][1].includes('10.8.1.31') && rx[2] === 2, rx);
  ok('regex: replace', rx[3]?.startsWith('ERROR 10.8.1.30:3306'), rx[3]);
  await shot('5-regex');
  await js(`setv(document.querySelector('.tl-rx'),'(?P<ip>\\\\d+)(');await s(300);`);
  const rxe = await js(`return [txt('.tl-work .tl-st.bad'), txt('.tl-work .tl-warn')]`);
  ok('regex: error in Chinese + Python note', rxe[0][0]?.includes('✕') && rxe[1][0]?.includes('Python'), rxe);
  await js(`setv(document.querySelector('.tl-rx'),'');q('.tl-work button','手机号').click();await s(300);`);
  ok('regex: snippet inserted', (await js(`return document.querySelector('.tl-rx').value`)).includes('1[3-9]'), null);

  // ---- 证书
  await tool('证书解析');
  nextPick = certFile;
  await js(`q('.tl-work button','选择文件').click();await s(700);`);
  const c = await js(`return [txt('.tl-work .tl-tr'), txt('.tl-work .tl-kv .v'), document.querySelector('.tl-work .tl-warn')?.textContent]`);
  ok('cert: SM2 chain listed with order, role, 国密', c[0][1]?.includes('*.smartpark.test') && c[0][1].includes('国密') && c[0][2]?.includes('根证书'), c[0]);
  ok('cert: details SM2 / SM3withSM2 / SAN', c[1].some((v) => v.includes('SM2 公钥 · SM3withSM2 签名')) && c[1].some((v) => v.includes('10.8.1.21')), c[1]);
  ok('cert: expiry warning', /天后过期/.test(c[2]), c[2]);
  await js(`setv(document.querySelector('.tl-warn input'),'10.8.1.21');await s(200);`);
  ok('cert: host check IP in cert', (await js(`return document.querySelector('.tl-warn').textContent`)).includes('✓ 这个地址在证书里'), null);
  await shot('6-cert');
  await js(`setv(document.querySelector('.tl-warn input'),'a.b.smartpark.test');await s(200);`);
  ok('cert: wildcard does not match 2 labels', (await js(`return document.querySelector('.tl-warn').textContent`)).includes('✕'), null);
  await js(`[...document.querySelectorAll('.tl-work .tl-tr.click')][1].click();await s(300);`);
  const sub2 = await js(`return txt('.tl-work .tl-kv .v')[0]`);
  ok('cert: select 2nd cert shows CA', sub2.includes('CN=') && !sub2.includes('smartpark'), sub2);
  nextPick = p7b;
  await js(`q('.tl-work button','选择文件').click();await s(700);`);
  ok('cert: .p7b (DER) gives 2 certs', (await js(`return txt('.tl-work .tl-tr.click').length`)) === 2, null);
  await js(`q('.tl-work button','导出为 PEM').click();await s(400);`);
  const pem = saved.at(-1) && fs.readFileSync(path.join(tmp, saved.at(-1).name), 'utf8');
  ok('cert: export PEM has 2 certs', pem && pem.split('BEGIN CERTIFICATE').length === 3, saved.at(-1));
  await js(`setv(document.querySelector('.tl-work textarea'),'hello');await s(300);`);
  ok('cert: garbage input error', (await js(`return txt('.tl-work .tl-st.bad')[0]`))?.includes('没找到证书'), null);

  // light theme check of two screens
  await js(`document.documentElement.setAttribute('data-theme','light');await s(300);`);
  nextPick = certFile;
  await js(`q('.tl-work button','选择文件').click();await s(700);`);
  await shot('7-cert-light');
  await tool('CSV → SQL'); await shot('8-csv-light');

  // badges cleared after opening
  const badges = await js(`return txt('.tl-new').length`);
  ok('新 badges gone after each tool was opened', badges === 0, badges);

  fs.writeFileSync(path.join(__dirname, '_s48.json'), JSON.stringify(checks, null, 1));
  console.log(`DONE ${checks.filter((x) => x.pass).length}/${checks.length}`);
  app.quit();
});
