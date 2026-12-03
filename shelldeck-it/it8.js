// Integration test: Nacos against a real server (standalone, 127.0.0.1:8848, auth on, user nacos/nacos).
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api, GuardBlocked } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');
const NPORT = Number(process.env.NACOS_PORT || 8848);
const NPASS = process.env.NACOS_PASS || 'nacos';

const results = [];
let ok = 0, fail = 0;
async function t(name, fn) {
  try { await fn(); ok++; results.push(`  PASS  ${name}`); }
  catch (e) { fail++; results.push(`  FAIL  ${name}\n        ${e.stack || e.message}`); }
}

// Raw Nacos call used to seed data and to simulate "someone else edited it".
function nacos(method, p, form) {
  return new Promise((resolve, reject) => {
    const body = form ? new URLSearchParams(form).toString() : undefined;
    const rq = http.request({ host: '127.0.0.1', port: NPORT, method, path: '/nacos' + p, headers: body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {} }, (res) => {
      let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode, body: b }));
    });
    rq.on('error', reject);
    if (body) rq.write(body);
    rq.end();
  });
}

(async () => {
  const login = JSON.parse((await nacos('POST', '/v1/auth/login', { username: 'nacos', password: NPASS })).body);
  const tk = `accessToken=${login.accessToken}`;
  const ns = 'it8-' + Date.now();
  await nacos('POST', `/v1/console/namespaces?${tk}`, { customNamespaceId: ns, namespaceName: 'park-test', namespaceDesc: 'it8' });
  const ns2 = ns + '-b';
  await nacos('POST', `/v1/console/namespaces?${tk}`, { customNamespaceId: ns2, namespaceName: 'park-prod', namespaceDesc: 'it8' });
  const yaml1 = 'server:\n  port: 8080\nspring:\n  kafka:\n    consumer:\n      max-poll-records: 500\n';
  await nacos('POST', `/v1/cs/configs?${tk}`, { dataId: 'alarm-service.yaml', group: 'DEFAULT_GROUP', tenant: ns, content: yaml1, type: 'yaml' });
  await nacos('POST', `/v1/cs/configs?${tk}`, { dataId: 'alarm-service.yaml', group: 'DEFAULT_GROUP', tenant: ns2, content: yaml1.replace('500', '200'), type: 'yaml' });
  await nacos('POST', `/v1/ns/instance?${tk}`, { serviceName: 'alarm-service', ip: '10.20.2.11', port: '8080', namespaceId: ns, ephemeral: 'false' });
  await nacos('POST', `/v1/ns/instance?${tk}`, { serviceName: 'alarm-service', ip: '10.20.2.12', port: '8080', namespaceId: ns, ephemeral: 'false' });
  await new Promise((r) => setTimeout(r, 1500));

  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it8-')));
  store.unlock('test-master');
  const api = new Api(store, () => {});
  const certs = api.importCert('k', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT8' });
  const prod = store.data.envs.find((e) => e.kind === 'prod');
  const test = store.data.envs.find((e) => e.kind === 'test');
  const base = { id: '', type: 'nacos', host: '127.0.0.1', port: NPORT, username: 'nacos', jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0, nacos: { contextPath: '/nacos' } };
  const cProd = api.saveConnection({ ...base, envId: prod.id, name: 'nacos-prod' }, NPASS);
  const cTest = api.saveConnection({ ...base, envId: test.id, name: 'nacos-test' }, NPASS);
  const cRo = api.saveConnection({ ...base, envId: test.id, name: 'nacos-ro', readOnly: true }, NPASS);
  const cBad = api.saveConnection({ ...base, envId: test.id, name: 'nacos-bad' }, 'wrong-password');
  const jump = api.saveConnection({ id: '', envId: test.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });
  const cJump = api.saveConnection({ ...base, envId: test.id, name: 'nacos-jump', jumpChain: [jump.id] }, NPASS);

  let sid, cfg;
  await t('登录并列出命名空间', async () => {
    const r = await api.openSession(cProd.id);
    sid = r.sid;
    assert.match(r.info, /Nacos/);
    const nss = await api.ncNamespaces(sid);
    assert.ok(nss.find((n) => n.id === ns && n.name === 'park-test'));
  });

  await t('错误密码给出中文原因', async () => {
    const r = await api.testConnection(cBad);
    assert.equal(r.ok, false);
    assert.match(r.error, /用户名或密码错误/);
  });

  await t('配置列表和读取内容', async () => {
    const l = await api.ncConfigs(sid, ns, { dataId: 'alarm' });
    assert.equal(l.items.length, 1);
    assert.equal(l.items[0].type, 'yaml');
    cfg = await api.ncConfig(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml');
    assert.equal(cfg.content, yaml1);
    assert.ok(cfg.md5);
  });

  await t('格式错误的 YAML 不能发布', async () => {
    await assert.rejects(api.ncPublish(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', 'server:\n  port: 1\n bad: x\n', 'yaml', cfg.md5, 'nacos-prod'), /未发布：YAML/);
  });

  await t('生产环境发布要输入连接名；发布后内容更新', async () => {
    const next = yaml1.replace('500', '200');
    await assert.rejects(api.ncPublish(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', next, 'yaml', cfg.md5), (e) => e instanceof GuardBlocked);
    cfg = await api.ncPublish(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', next, 'yaml', cfg.md5, 'nacos-prod');
    assert.equal(cfg.content, next);
  });

  await t('别人先改过：发布被拒绝，不覆盖', async () => {
    const stale = cfg.md5;
    await nacos('POST', `/v1/cs/configs?${tk}`, { dataId: 'alarm-service.yaml', group: 'DEFAULT_GROUP', tenant: ns, content: yaml1.replace('500', '300'), type: 'yaml' });
    await new Promise((r) => setTimeout(r, 500));
    await assert.rejects(api.ncPublish(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', 'x: 1\n', 'yaml', stale, 'nacos-prod'), /已被其他人修改/);
    cfg = await api.ncConfig(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml');
    assert.match(cfg.content, /300/);
  });

  await t('历史版本和回滚', async () => {
    await new Promise((r) => setTimeout(r, 1000));
    const hs = await api.ncHistory(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml');
    assert.ok(hs.length >= 2, `history ${hs.length}`);
    // Find the version whose content is the original (500).
    let target;
    for (const x of hs) { const c = await api.ncHistoryDetail(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', x.nid); if (c === yaml1) { target = x; break; } }
    assert.ok(target, 'original version in history');
    await assert.rejects(api.ncRollback(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', target.nid, cfg.md5), (e) => e instanceof GuardBlocked);
    cfg = await api.ncRollback(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', target.nid, cfg.md5, 'nacos-prod');
    assert.equal(cfg.content, yaml1);
  });

  await t('跨环境对比：两个命名空间相差 1 行', async () => {
    const tsid = (await api.openSession(cTest.id)).sid;
    const r = await api.ncCompare(sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', tsid, ns2);
    assert.equal(r.hunks, 1);
    assert.equal(r.lines, 2);
    api.closeSession(tsid);
  });

  await t('测试环境发布不需要输入连接名', async () => {
    const tsid = (await api.openSession(cTest.id)).sid;
    const c = await api.ncConfig(tsid, ns2, 'DEFAULT_GROUP', 'alarm-service.yaml');
    const r = await api.ncPublish(tsid, ns2, 'DEFAULT_GROUP', 'alarm-service.yaml', c.content + 'extra: 1\n', 'yaml', c.md5);
    assert.match(r.content, /extra: 1/);
    api.closeSession(tsid);
  });

  await t('只读连接：发布、删除、下线都被拦截', async () => {
    const rsid = (await api.openSession(cRo.id)).sid;
    const c = await api.ncConfig(rsid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml');
    await assert.rejects(api.ncPublish(rsid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', 'a: 1\n', 'yaml', c.md5), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.ncDelete(rsid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml', 'nacos-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    await assert.rejects(api.ncInstanceEnabled(rsid, ns, 'DEFAULT_GROUP', 'alarm-service', '10.20.2.11', 8080, false, false, 'DEFAULT', 'nacos-ro'), (e) => e instanceof GuardBlocked && e.readOnly);
    api.closeSession(rsid);
  });

  await t('服务列表和实例；下线需确认，上线恢复', async () => {
    const ss = await api.ncServices(sid, ns);
    const s = ss.find((x) => x.name === 'alarm-service');
    assert.ok(s, 'service listed');
    assert.equal(s.instances, 2);
    await assert.rejects(api.ncInstanceEnabled(sid, ns, s.group, s.name, '10.20.2.12', 8080, false, false, 'DEFAULT'), (e) => e instanceof GuardBlocked);
    await api.ncInstanceEnabled(sid, ns, s.group, s.name, '10.20.2.12', 8080, false, false, 'DEFAULT', 'nacos-prod');
    await new Promise((r) => setTimeout(r, 800));
    let ins = await api.ncInstances(sid, ns, s.group, s.name);
    assert.equal(ins.find((i) => i.ip === '10.20.2.12').enabled, false);
    await api.ncInstanceEnabled(sid, ns, s.group, s.name, '10.20.2.12', 8080, true, false, 'DEFAULT');
    await new Promise((r) => setTimeout(r, 800));
    ins = await api.ncInstances(sid, ns, s.group, s.name);
    assert.equal(ins.find((i) => i.ip === '10.20.2.12').enabled, true);
  });

  await t('经 SSH 跳板访问 Nacos', async () => {
    const r = await api.openSession(cJump.id);
    assert.deepEqual(r.hops, ['jump']);
    const c = await api.ncConfig(r.sid, ns, 'DEFAULT_GROUP', 'alarm-service.yaml');
    assert.equal(c.content, yaml1);
    api.closeSession(r.sid);
  });

  await t('删除配置需确认', async () => {
    await assert.rejects(api.ncDelete(sid, ns2, 'DEFAULT_GROUP', 'alarm-service.yaml'), (e) => e instanceof GuardBlocked);
    await api.ncDelete(sid, ns2, 'DEFAULT_GROUP', 'alarm-service.yaml', 'nacos-prod');
    assert.equal(await api.ncConfig(sid, ns2, 'DEFAULT_GROUP', 'alarm-service.yaml'), null);
  });

  api.closeAll();
  console.log('\n=== ShellDeck Nacos 测试 ===');
  console.log(results.join('\n'));
  console.log(`\nPASS ${ok} FAIL ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('harness error:', e); process.exit(2); });
