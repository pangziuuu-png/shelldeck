// v0.19 API client: direct send, auto fallback through a real SSH tunnel, forced SSH route, prod write
// confirmation, {ip} + per-env vars, secret vars masked in history/preview, curl import.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http'), net = require('net');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' ' + x); } };

(async () => {
  // A web service on 127.0.0.1. Directly it's reachable from this machine; the "unreachable" case uses
  // a TEST-NET address (192.0.2.x, guaranteed non-routable) that only the SSH side "resolves" via the tunnel:
  // the test SSH server dials whatever host it's given, so we point it at 127.0.0.1 on its side.
  const seen = [];
  const web = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      seen.push({ method: req.method, url: req.url, host: req.headers.host, auth: req.headers.authorization, tenant: req.headers['x-tenant-id'], body });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ code: 0, msg: 'success', path: req.url, method: req.method }));
    });
  });
  await new Promise((r) => web.listen(0, '127.0.0.1', r));
  const webPort = web.address().port;

  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it17-')));
  store.unlock('pw-123456');
  const api = new Api(store, () => {});
  api.saveProject({ name: 'liteaiss' });
  const proj = store.data.projects[0];
  const env = (k) => store.data.envs.find((e) => e.kind === k);
  // SSH for test env points at the test server; its {ip} is 127.0.0.1.
  api.saveConnection({ id: '', envId: env('test').id, name: 'test-ssh', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
  api.saveConnection({ id: '', envId: env('prod').id, name: 'prod-ssh', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');

  // Variables: plain per-env tenant, secret token.
  api.apiSaveVars(proj.id, [
    { name: 'tenant', secret: false, values: { [env('test').id]: '2001', [env('prod').id]: '1001' } },
    { name: 'token', secret: true, values: { [env('test').id]: 'tok-test-SECRET', [env('prod').id]: 'tok-prod-SECRET' } },
  ]);
  let threw = '';
  try { api.apiSaveVars(proj.id, [{ name: 'ip', secret: false, values: {} }]); } catch (e) { threw = e.message; }
  ok('{ip} is reserved', /保留/.test(threw), threw);
  const listed = api.apiList(proj.id);
  ok('secret values never sent back to the UI', JSON.stringify(listed.vars).indexOf('SECRET') < 0, JSON.stringify(listed.vars));
  ok('secret stored in the vault, not data.json', !fs.readFileSync(store.dataFile, 'utf8').includes('SECRET'));

  const base = { id: '', projectId: proj.id, folder: '告警', name: '查询告警', method: 'GET', url: `http://{ip}:${webPort}/api/alarm/list`,
    params: [{ key: 'level', value: 'ERROR', on: true }], headers: [{ key: 'X-Tenant-Id', value: '{tenant}', on: true }],
    bodyKind: 'none', body: '', form: [], auth: { kind: 'bearer', token: '{token}' }, route: 'direct', insecure: false, updatedAt: 0 };

  // 1) Direct.
  let r = await api.apiSend(base, env('test').id);
  ok('direct send 200 with JSON', r.status === 200 && JSON.parse(r.body).code === 0 && r.via === '直连', JSON.stringify(r).slice(0, 200));
  ok('vars filled on the wire', seen[0].url === '/api/alarm/list?level=ERROR' && seen[0].tenant === '2001' && seen[0].auth === 'Bearer tok-test-SECRET', JSON.stringify(seen[0]));
  ok('pretty JSON returned', typeof r.pretty === 'string' && r.pretty.includes('\n  "code"'));

  // 2) Forced SSH route: request travels through the SSH server, which dials {ip}=127.0.0.1 on its side.
  r = await api.apiSend({ ...base, route: 'ssh' }, env('test').id);
  ok('forced SSH route works', r.status === 200 && /经 SSH「test-ssh」/.test(r.via), r.via);
  ok('Host header is the real host, not the tunnel port', seen[1].host === `127.0.0.1:${webPort}`, seen[1].host);

  // 3) Auto: direct to a port nothing listens on locally fails fast -> retried over SSH.
  //    Make it reachable only "from the SSH side": a listener the SSH server can dial but we can't
  //    is hard to fake on one box, so assert the fallback path is taken on ECONNREFUSED.
  const dead = await new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  // Prove the SSH attempt really happens: count tunnels opened through the SSH chain.
  const ssh = require(path.join(APP, 'main', 'ssh'));
  let tunnels = 0;
  const openOrig = ssh.Tunnel.prototype.open;
  ssh.Tunnel.prototype.open = function (...a) { tunnels++; return openOrig.apply(this, a); };
  let autoErr = '';
  try { await api.apiSend({ ...base, route: 'auto', url: `http://{ip}:${dead}/x` }, env('test').id); } catch (e) { autoErr = e.message; }
  ok('auto falls back to SSH on a refused connection', tunnels === 1, `tunnels=${tunnels} err=${autoErr}`);
  // And a direct success opens no tunnel.
  tunnels = 0;
  const autoOk0 = await api.apiSend({ ...base, route: 'auto' }, env('test').id);
  ok('auto opens no tunnel when direct works', tunnels === 0 && autoOk0.via === '直连', `tunnels=${tunnels}`);
  ssh.Tunnel.prototype.open = openOrig;
  const autoOk = await api.apiSend({ ...base, route: 'auto' }, env('test').id);
  ok('auto uses direct when it works', autoOk.via === '直连', autoOk.via);

  // 4) Production write needs confirmation; GET doesn't.
  const del = { ...base, method: 'DELETE', url: `http://{ip}:${webPort}/api/alarm/12`, params: [] };
  const n0 = seen.length;
  r = await api.apiSend(del, env('prod').id);
  ok('prod DELETE asks for confirmation and sends nothing', r.needsConfirm === true && seen.length === n0);
  r = await api.apiSend(del, env('prod').id, true);
  ok('confirmed prod DELETE is sent with prod vars', r.status === 200 && seen[seen.length - 1].method === 'DELETE' && seen[seen.length - 1].tenant === '1001');
  r = await api.apiSend(base, env('prod').id);
  ok('prod GET not blocked', r.status === 200 && !r.needsConfirm);

  // 5) Missing variable -> clear error naming it; nothing sent.
  const n1 = seen.length;
  let miss = '';
  try { await api.apiSend({ ...base, headers: [{ key: 'X', value: '{nope}', on: true }] }, env('test').id); } catch (e) { miss = e.message; }
  ok('missing var named, nothing sent', /\{nope\}/.test(miss) && seen.length === n1, miss);

  // 6) Errors are readable.
  let ref = '';
  try { await api.apiSend({ ...base, url: `http://{ip}:${dead}/x` }, env('test').id); } catch (e) { ref = e.message; }
  ok('refused connection explained', /拒绝连接/.test(ref), ref);

  // 7) History: masked secrets, capped, per project.
  const h = api.apiList(proj.id).history;
  ok('history recorded, newest first', h.length >= 6 && h[0].at >= h[h.length - 1].at);
  ok('history never contains secret values', JSON.stringify(h).indexOf('SECRET') < 0);
  ok('history records failures too', h.some((x) => x.error));

  // 8) Preview masks secrets in the visible curl; the real curl keeps them for copying.
  const pv = api.apiPreview({ ...base, url: `http://{ip}:${webPort}/q?t={token}` }, env('test').id);
  ok('preview masks secret in URL and curl', !pv.url.includes('SECRET') && !pv.curlMasked.includes('SECRET') && pv.curl.includes('tok-test-SECRET'));
  ok('preview flags prod writes', api.apiPreview(del, env('prod').id).needsConfirm === true);

  // 9) Save / list / delete; curl import turns the env host into {ip}.
  const saved = api.apiSave(base);
  ok('saved request listed', api.apiList(proj.id).requests.some((x) => x.id === saved.id));
  const fc = api.apiFromCurl(`curl -X POST 'http://127.0.0.1:${webPort}/api/login' -H 'Content-Type: application/json' -d '{"u":"a"}'`, proj.id, env('test').id);
  ok('curl import: {ip} + JSON body', fc.url === `http://{ip}:${webPort}/api/login` && fc.bodyKind === 'json' && fc.method === 'POST', JSON.stringify(fc).slice(0, 200));
  api.apiDelete(saved.id);
  ok('deleted', !api.apiList(proj.id).requests.some((x) => x.id === saved.id));

  // 10) Response extraction: "login" returns a token, extracted into {token} for the test env only;
  //     the next request carries it. A 401 extracts nothing. Secret var stays out of data.json.
  const login = { ...base, name: '登录', method: 'POST', url: `http://{ip}:${webPort}/login`, params: [], headers: [], auth: { kind: 'none' },
    bodyKind: 'json', body: '{"u":"a"}', extract: [{ var: 'token', from: 'json', path: 'path', on: true }, { var: 'tenantFromHdr', from: 'header', path: 'Content-Type', on: true }] };
  const lr = await api.apiSend(login, env('test').id);
  ok('extraction results returned, secret masked', lr.extracted.length === 2 && lr.extracted[0].ok && lr.extracted[0].value === '••••••' && lr.extracted[1].value === 'application/json', JSON.stringify(lr.extracted));
  const after = await api.apiSend(base, env('test').id);
  ok('next request carries the extracted token', seen[seen.length - 1].auth === 'Bearer /login', seen[seen.length - 1].auth);
  await api.apiSend(base, env('prod').id);
  ok('prod still uses its own token', seen[seen.length - 1].auth === 'Bearer tok-prod-SECRET', seen[seen.length - 1].auth);
  ok('extracted secret not in data.json', !fs.readFileSync(store.dataFile, 'utf8').includes('"/login"'));
  ok('new plain var created for the header value', api.apiList(proj.id).vars.some((v) => v.name === 'tenantFromHdr' && !v.secret && v.values[env('test').id] === 'application/json'));
  void after;

  api.closeAll(); web.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
