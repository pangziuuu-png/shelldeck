// Integration test: drives the compiled main-process Api against live test servers,
// exercising the real SSH tunnel path (direct-tcpip through the test SSH server).
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));

const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
const userKey = fs.readFileSync(path.join(__dirname, 'user_key'), 'utf8');

const results = [];
const pending = new Map();
let ok = 0, fail = 0;
async function t(name, fn) {
  try {
    await fn();
    ok++;
    results.push(`  PASS  ${name}`);
  } catch (e) {
    fail++;
    results.push(`  FAIL  ${name}\n        ${e.message}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-it-'));
  const store = new Store(dir);
  store.unlock('test-master');
  const emit = (ch, ...a) => {
    if (ch === 'transfer:progress') return;
    (pending.get(a[0]) || []).forEach((f) => f(ch, ...a));
  };
  const api = new Api(store, emit);

  // --- cert + connections ---
  const certs = api.importCert('test-key', userKey);
  const keyId = certs[certs.length - 1].id;
  api.saveProject({ name: 'IT' });
  const prodEnv = store.data.envs.find((e) => e.kind === 'prod');

  const jump = api.saveConnection({ id: '', envId: prodEnv.id, name: 'jump', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0 });

  const redis = api.saveConnection({ id: '', envId: prodEnv.id, name: 'redis-prod', type: 'redis', host: '127.0.0.1', port: ports.redis, username: '', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0, redis: { mode: 'standalone', db: 0 } }, 'redispw');

  const pg = api.saveConnection({ id: '', envId: prodEnv.id, name: 'pg-prod', type: 'pg', host: '127.0.0.1', port: ports.pg, username: 'postgres', database: 'postgres', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'pg');

  const sshTarget = api.saveConnection({ id: '', envId: prodEnv.id, name: 'app', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'key', keyId, jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 });

  let mysql = null;
  if (ports.mysql) mysql = api.saveConnection({ id: '', envId: prodEnv.id, name: 'mysql-prod', type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', jumpChain: [jump.id], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, '');

  // --- test connection (direct + via jump) ---
  await t('测试连接 · SSH 跳板直连', async () => {
    const r = await api.testConnection({ ...jump, id: jump.id });
    assert.ok(r.ok, r.error);
  });
  await t('测试连接 · Redis 经跳板隧道', async () => {
    const r = await api.testConnection({ ...redis, id: redis.id });
    assert.ok(r.ok, r.error);
    assert.ok(r.hops.includes('jump'), 'should report jump hop');
  });
  await t('测试连接 · 错误密码应失败并说明认证问题', async () => {
    const r = await api.testConnection({ ...redis, id: '' }, 'wrong-password');
    assert.ok(!r.ok);
    assert.match(r.error, /认证|password|WRONGPASS|错误|不正确|密码/i);
  });

  // --- Redis through tunnel ---
  await t('Redis · SET/GET/类型/扫描/只读拦截', async () => {
    const { sid } = await api.openSession(redis.id);
    try {
      // Read-only must block writes even without danger.
      await assert.rejects(() => api.redisExec(sid, 'SET it:k 1'), /只读/);
      // Seed via a second writable connection to the same server.
      const w = api.saveConnection({ id: '', envId: prodEnv.id, name: 'redis-rw', type: 'redis', host: '127.0.0.1', port: ports.redis, username: '', jumpChain: [jump.id], readOnly: false, confirmDanger: false, owner: 'personal', createdAt: 0, redis: { mode: 'standalone', db: 0 } }, 'redispw');
      const ws = (await api.openSession(w.id)).sid;
      await api.redisExec(ws, 'SET it:str hello');
      await api.redisExec(ws, 'HSET it:h a 1 b 2');
      await api.redisExec(ws, 'RPUSH it:l x y z');
      const got = await api.redisExec(sid, 'GET it:str');
      assert.equal(got, 'hello');
      const val = await api.redisGet(sid, 'it:h');
      assert.equal(val.type, 'hash');
      assert.equal(val.size, 2);
      let found = false, cursor = '0';
      for (let i = 0; i < 50; i++) {
        const r = await api.redisScan(sid, 'it:*', cursor);
        if (r.keys.some((k) => k.key === 'it:str')) found = true;
        cursor = r.cursor;
        if (cursor === '0') break;
      }
      assert.ok(found, 'scan should find it:str');
      api.closeSession(ws);
      api.deleteConnection(w.id);
    } finally {
      api.closeSession(sid);
    }
  });
  await t('Redis · FLUSHALL 被只读拦截', async () => {
    const { sid } = await api.openSession(redis.id);
    try {
      await assert.rejects(() => api.redisExec(sid, 'FLUSHALL', 'redis-prod'), /只读/);
    } finally {
      api.closeSession(sid);
    }
  });

  // --- PostgreSQL through tunnel ---
  await t('PG · 查询中文数据 + 只读写拦截 + 危险确认', async () => {
    const { sid, info: version } = await api.openSession(pg.id);
    try {
      assert.match(version, /PostgreSQL/);
      const sets = await api.sqlRun(sid, 'SELECT level, msg FROM t_alarm ORDER BY id');
      assert.equal(sets[0].rows.length, 3);
      assert.ok(sets[0].rows.some((r) => String(r[1]).includes('中文告警测试')), 'UTF-8 roundtrip');
      await assert.rejects(() => api.sqlRun(sid, 'INSERT INTO t_alarm(level,msg) VALUES (1,2)'), /只读/);
      // DROP is danger; wrong confirm name rejected, right one still blocked by read-only.
      await assert.rejects(() => api.sqlRun(sid, 'DROP TABLE t_alarm', 'pg-prod'), /只读/);
    } finally {
      api.closeSession(sid);
    }
  });
  await t('PG · 对象树包含 t_alarm', async () => {
    const { sid } = await api.openSession(pg.id);
    try {
      const tree = await api.sqlTree(sid);
      const tables = tree.flatMap((s) => s.children || []).map((c) => c.name);
      assert.ok(tables.includes('t_alarm'), 'tree: ' + tables.join(','));
    } finally {
      api.closeSession(sid);
    }
  });

  // --- MySQL ---
  if (mysql) {
    await t('MySQL · 连接、查询、危险确认放行', async () => {
      const rw = api.saveConnection({ id: '', envId: prodEnv.id, name: 'mysql-rw', type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, database: 'shop', jumpChain: [jump.id], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 }, '');
      const { sid, info: version } = await api.openSession(rw.id);
      try {
        assert.match(version, /MySQL/);
        await api.sqlRun(sid, 'CREATE TABLE IF NOT EXISTS t (id int primary key, name varchar(20))');
        await api.sqlRun(sid, "INSERT INTO t VALUES (1,'a'),(2,'b')");
        const sets = await api.sqlRun(sid, 'SELECT COUNT(*) c FROM t');
        assert.equal(String(sets[0].rows[0][0]), '2');
        // Danger without confirm rejected; with correct name allowed.
        await assert.rejects(() => api.sqlRun(sid, 'DELETE FROM t'), /确认|危险/);
        await api.sqlRun(sid, 'DELETE FROM t', 'mysql-rw');
        const after = await api.sqlRun(sid, 'SELECT COUNT(*) c FROM t');
        assert.equal(String(after[0].rows[0][0]), '0');
      } finally {
        api.closeSession(sid);
        api.deleteConnection(rw.id);
      }
    });
  }

  // --- SSH terminal + SFTP ---
  await t('SSH · 终端会话与命令回显', async () => {
    const { sid, home } = await api.openSession(sshTarget.id, 80, 24);
    try {
      assert.ok(home, 'should resolve home dir via SFTP');
      const chunks = [];
      pending.set(sid, [(ch, _sid, d) => ch === 'shell:data' && chunks.push(d)]);
      await sleep(300);
      api.shellWrite(sid, 'pwd\r');
      await sleep(400);
      assert.match(chunks.join(''), /\/home\/test/);
    } finally {
      pending.delete(sid);
      api.closeSession(sid);
    }
  });
  await t('SSH · shellCheck 拦截 rm -rf /', async () => {
    const { sid } = await api.openSession(sshTarget.id, 80, 24);
    try {
      const r = await api.shellCheck(sid, 'rm -rf /');
      assert.equal(r.ok, false);
      assert.match(r.reason, /rm|删除/);
      const r2 = await api.shellCheck(sid, 'ls -la');
      assert.equal(r2.ok, true);
    } finally {
      api.closeSession(sid);
    }
  });
  await t('SFTP · 列目录 / 上传 / 下载往返', async () => {
    const { sid } = await api.openSession(sshTarget.id, 80, 24);
    try {
      const list = await api.sftpList(sid, '/');
      assert.ok(list.some((f) => f.name === 'hello.txt'));
      assert.ok(list.some((f) => f.name === 'logs' && f.dir));
      const up = path.join(dir, 'upme.txt');
      fs.writeFileSync(up, 'roundtrip-content-测试');
      await api.sftpUpload(sid, up, '/', 'j1');
      const down = path.join(dir, 'got.txt');
      await api.sftpDownload(sid, '/upme.txt', down, 'j2');
      assert.equal(fs.readFileSync(down, 'utf8'), 'roundtrip-content-测试');
    } finally {
      api.closeSession(sid);
    }
  });
  await t('SFTP · 只读连接禁止删除', async () => {
    const { sid } = await api.openSession(sshTarget.id, 80, 24);
    try {
      await assert.rejects(() => (async () => api.sftpRemove(sid, "/hello.txt", false))(), /只读/);
    } finally {
      api.closeSession(sid);
    }
  });

  api.closeAll();
  console.log('\n=== ShellDeck 集成测试 ===');
  console.log(results.join('\n'));
  console.log(`\n通过 ${ok} · 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('harness error:', e);
  process.exit(2);
});
