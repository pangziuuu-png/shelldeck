// v0.15 console "经跳板机打开": real SSH hop (test server from servers.js) -> forward -> localhost URL.
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), http = require('http');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' ' + x); } };

(async () => {
  // A "Nacos" only reachable from the jump host's side (here: 127.0.0.1, dialled by the SSH server).
  const web = http.createServer((req, res) => res.end(`console ok ${req.url}`));
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const webPort = web.address().port;

  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it15-')));
  store.unlock('pw-123456');
  const api = new Api(store, () => {});
  const opened = [];
  api.openUrl = async (u) => { opened.push(u); };
  api.saveProject({ name: 'p' });
  const env = store.data.envs[0];
  const sshConn = api.saveConnection({ id: '', envId: env.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
  const [c] = api.consoleSave({ id: '', envId: env.id, name: 'Nacos', url: `http://{ip}:${webPort}/nacos`, viaJump: true });

  // Probe skips via-jump consoles (they're checked when opened).
  const pr = await api.consoleProbe([c.id]);
  ok('probe skips via-jump', pr[c.id].ok && /跳板/.test(pr[c.id].error || ''), JSON.stringify(pr));

  let r;
  try { r = await api.consoleOpen(c.id); } catch (e) { ok('open via jump', false, e.message); }
  if (r) {
    ok('opens a localhost URL', /^http:\/\/127\.0\.0\.1:\d+\/nacos$/.test(r.url) && r.forward > 0, r.url);
    ok('browser got that URL', opened[0] === r.url);
    const body = await new Promise((res, rej) => http.get(r.url, (s) => { let b = ''; s.on('data', (d) => (b += d)); s.on('end', () => res(b)); }).on('error', rej));
    ok('traffic really flows through the forward', body === 'console ok /nacos', body);
    // Opening again reuses the same forward rule instead of creating another.
    const r2 = await api.consoleOpen(c.id);
    ok('reuses the forward rule', r2.forward === r.forward && api.fwList().rules.length === 1, JSON.stringify(api.fwList().rules.map((x) => x.localPort)));
  }
  // Direct console: opens the resolved URL as-is, no forward.
  const [d] = api.consoleSave({ id: '', envId: env.id, name: 'Direct', url: `http://{ip}:${webPort}` });
  const rd = await api.consoleOpen(d.id);
  ok('direct opens resolved URL', rd.url === `http://127.0.0.1:${webPort}` && rd.forward === undefined, JSON.stringify(rd));
  // Env with no SSH: clear error.
  const env2 = store.data.envs[1];
  const [n] = api.consoleSave({ id: '', envId: env2.id, name: 'NoSsh', url: 'http://{ip}:8848' });
  let err = '';
  try { await api.consoleOpen(n.id); } catch (e) { err = e.message; }
  ok('no SSH -> clear error', /SSH/.test(err), err);
  void sshConn;
  api.closeAll(); web.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
