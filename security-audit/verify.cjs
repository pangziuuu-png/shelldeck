// Local security reproductions. Uses dummy secrets, temporary files, in-memory
// PostgreSQL and loopback SSH only. Never opens a file with an OS application.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { spawnSync } = require('node:child_process');
const { pathToFileURL } = require('node:url');

const root = path.resolve(__dirname, '..');
const clientRoot = path.join(root, 'shelldeck');
const serverRoot = path.join(root, 'shelldeck-server');
process.env.NODE_ENV = 'test';
process.env.NODE_PATH = [path.join(clientRoot, 'node_modules'), path.join(serverRoot, 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter);
Module._initPaths();

const results = [];
const temporary = [];
function temp(label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `shelldeck-${label}-`));
  temporary.push(dir);
  return dir;
}
function compile(project, config, esm) {
  const dir = temp(esm ? 'server-security' : 'security');
  const r = spawnSync(process.execPath, [path.join(project, 'node_modules/typescript/bin/tsc'), '-p', config, '--outDir', dir, '--sourceMap', 'false'], { cwd: project, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`Compilation failed: ${r.stdout}\n${r.stderr}`);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: esm ? 'module' : 'commonjs' }));
  if (esm) fs.symlinkSync(path.join(project, 'node_modules'), path.join(dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir');
  return dir;
}
async function check(id, fn) {
  const evidence = await fn();
  results.push({ id, reproduced: true, evidence });
  console.log(JSON.stringify(results.at(-1)));
}
function cleanup() {
  const base = fs.realpathSync.native(os.tmpdir()).toLowerCase() + path.sep;
  for (const dir of temporary.reverse()) {
    if (!fs.existsSync(dir)) continue;
    const resolved = fs.realpathSync.native(dir);
    if (!resolved.toLowerCase().startsWith(base) || !path.basename(resolved).startsWith('shelldeck-')) throw new Error('Refused to remove unexpected temporary path');
    const link = path.join(resolved, 'node_modules');
    if (fs.existsSync(link) && fs.lstatSync(link).isSymbolicLink()) fs.unlinkSync(link);
    fs.rmSync(resolved, { recursive: true, force: true });
  }
}

(async () => {
  const clientBuild = process.argv[2] || compile(clientRoot, 'tsconfig.main.json', false);
  const serverBuild = process.argv[3] || compile(serverRoot, 'tsconfig.build.json', true);
  const { Store } = require(path.join(clientBuild, 'store.js'));
  const { Api } = require(path.join(clientBuild, 'api.js'));
  const { TeamClient } = require(path.join(clientBuild, 'team.js'));
  const { RemoteEdits } = require(path.join(clientBuild, 'remoteedit.js'));
  const { ShellSession } = require(path.join(clientBuild, 'drivers/shell.js'));
  const { connectChain } = require(path.join(clientBuild, 'ssh.js'));
  const { checkSql, splitStatements } = require(path.join(clientBuild, 'guard.js'));
  const store = new Store(temp('dummy-vault'));
  store.unlock('Audit-only-master-password-123');
  const api = new Api(store, () => {});
  try {
    await check('SD-01', async () => {
      const password = 'AUDIT_DUMMY_SERVER_PASSWORD_123';
      const key = 'AUDIT_DUMMY_PRIVATE_KEY_DO_NOT_USE';
      store.data.projects.push({ id: 'p', code: 'AUDIT', codeConfirmed: true, name: 'Audit', owner: 'personal', createdAt: 0 });
      store.data.envs.push({ id: 'e', projectId: 'p', name: 'Audit', kind: 'dev' });
      store.data.connections.push({ id: 'c', envId: 'e', name: 'Audit', type: 'ssh', host: '127.0.0.1', port: 22, username: 'audit', authMethod: 'password', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 });
      store.data.certs.push({ id: 'cert', envId: 'e', name: 'Audit dummy key', kind: 'private', owner: 'personal', createdAt: 0 });
      store.setSecret('passwords', 'c', password);
      store.setSecret('certs', 'cert', key);
      store.setSecret('passwords', 'account:token', 'sds_AUDIT_DUMMY_TOKEN');
      const team = new TeamClient(store, {
        config: () => ({ server: 'https://audit.invalid' }),
        fetch: async () => new Response(JSON.stringify({ id: 'audit-team-project', revision: 1 }), { status: 200 }),
      });
      await team.share('p', 'audit-team'); // Stubbed fetch: no network request.
      const plain = fs.readFileSync(store.dataFile, 'utf8');
      assert(plain.includes(password) && plain.includes(key));
      assert(!fs.readFileSync(store.vaultFile).includes(Buffer.from(password)));
      store.lock();
      assert(JSON.stringify(api.data()).includes(password));
      store.unlock('Audit-only-master-password-123');
      return { passwordAndKeyInPlainDataJson: true, stillReadableAfterLock: true, vaultRemainsEncrypted: true };
    });

    await check('SD-02', async () => {
      const opened = [];
      const edits = new RemoteEdits({
        download: async (_sid, _remote, local) => fs.writeFileSync(local, 'AUDIT ONLY - this file is never executed'),
        upload: async () => {}, openInEditor: async (local) => opened.push(path.extname(local)), notify: () => {},
      });
      try {
        for (const name of ['audit.cmd', 'audit.exe', 'audit.hta']) await edits.open('dummy-session', `/tmp/${name}`);
        assert.deepEqual(opened, ['.cmd', '.exe', '.hta']);
        return { executableExtensionsSentToDefaultOpener: opened, actualOsOpenCalls: 0 };
      } finally { edits.closeAll(); }
    });

    await check('SD-03', async () => {
      const { Server } = require('ssh2');
      const accepted = [];
      let port = 0;
      for (let i = 0; i < 2; i++) {
        const hostKey = crypto.generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs1', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } }).privateKey;
        let receivedPassword = false;
        const server = new Server({ hostKeys: [hostKey] }, (client) => {
          client.on('error', () => {});
          client.on('authentication', (ctx) => {
            if (ctx.method === 'password') { receivedPassword = ctx.password === 'AUDIT_DUMMY_SSH_PASSWORD'; ctx.accept(); }
            else ctx.reject();
          });
        });
        await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
        port = server.address().port;
        try {
          const chain = await connectChain({ getSecret: () => 'AUDIT_DUMMY_SSH_PASSWORD' }, [{ id: 'dummy', name: 'Audit', host: '127.0.0.1', port, username: 'audit', authMethod: 'password' }]);
          const closed = new Promise((resolve) => chain.last.once('close', resolve));
          chain.close();
          await closed;
          assert(receivedPassword);
          accepted.push(crypto.createHash('sha256').update(hostKey).digest('hex'));
        } finally { await new Promise((resolve) => server.close(resolve)); }
      }
      assert.notEqual(accepted[0], accepted[1]);
      return { distinctHostKeysAcceptedAtSameAddress: accepted.length, dummyPasswordReachedBothServers: true, address: '127.0.0.1' };
    });

    await check('SD-05', async () => {
      const { PGlite } = require('@electric-sql/pglite');
      const db = new PGlite();
      try {
        await db.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
        await assert.rejects(() => db.query('SELECT 1 AS n INTO audit_control'), /read-only/i);
        const batch = 'SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE; SELECT 1 AS n INTO audit_ro_bypass; EXPLAIN ANALYZE DELETE FROM audit_ro_bypass';
        assert.deepEqual(checkSql(batch), { write: false, danger: false });
        for (const sql of splitStatements(batch)) await db.query(sql);
        assert.equal((await db.query('SELECT count(*)::int AS n FROM audit_ro_bypass')).rows[0].n, 0);
        assert.throws(() => checkSql('WITH x AS (DELETE FROM audit_ro_bypass RETURNING *) SELECT * FROM x'), RangeError);
        return { writeBatchClassifiedAsRead: true, readOnlySessionChangedToReadWrite: true, tableCreatedAndRowDeleted: true, cteCausesRangeError: true, database: 'in-memory-only' };
      } finally { await db.close(); }
    });

    await check('SD-06', async () => {
      const writes = [];
      const session = Object.create(ShellSession.prototype);
      session.conn = { readOnly: true, name: 'Audit' };
      session.upload = async () => writes.push('upload');
      session.mkdir = async () => writes.push('mkdir');
      api.sessions.set('dummy-session', session);
      try {
        await api.sftpUpload('dummy-session', 'dummy-local', '/tmp/audit', 'dummy-job');
        await api.sftpMkdir('dummy-session', '/tmp/audit');
        await assert.rejects(() => api.sftpUploadTree('dummy-session', 'dummy-local', '/tmp/audit', 'dummy-job'), /只读/);
        assert.deepEqual(writes, ['upload', 'mkdir']);
        return { readOnlyWriteMethodsReachedDriver: writes, treeUploadControlWasBlocked: true, realServerWrites: 0 };
      } finally { api.sessions.delete('dummy-session'); }
    });

    await check('SD-07', async () => {
      const methods = Object.getOwnPropertyNames(Api.prototype).filter((m) => m !== 'constructor');
      assert(methods.includes('apiVarsFor'));
      store.data.apiVars = { p: [{ name: 'audit_token', secret: true, values: { e: '' } }] };
      store.setSecret('passwords', 'apivar:p:audit_token:e', 'AUDIT_DUMMY_API_TOKEN');
      assert.equal(api.apiVarsFor('p', 'e').audit_token, 'AUDIT_DUMMY_API_TOKEN');
      const main = fs.readFileSync(path.join(clientRoot, 'src/main/main.ts'), 'utf8');
      const preload = fs.readFileSync(path.join(clientRoot, 'src/main/preload.ts'), 'utf8');
      assert(main.includes('Object.getOwnPropertyNames(Api.prototype)'));
      assert(preload.includes('ipcRenderer.invoke(`api:${method}`'));
      return { privateMethodIncludedInIpcRegistration: 'apiVarsFor', privateMethodReturnsPlainSecret: true, electronIpcDeliveryTested: false };
    });

    await check('SD-08', async () => {
      const { buildApp } = await import(pathToFileURL(path.join(serverBuild, 'src/app.js')).href);
      const { SecretBox } = await import(pathToFileURL(path.join(serverBuild, 'src/secretbox.js')).href);
      const auditIps = [];
      const db = { query: async (sql, params) => { if (sql.startsWith('INSERT INTO audit_log')) auditIps.push(params.at(-1)); return { rows: [], rowCount: 0 }; } };
      const app = buildApp({ db, storage: {}, box: new SecretBox(null), config: { trustProxy: true, publicUrl: 'https://audit.invalid', sessionHours: 12, maxUploadMb: 5 } });
      try {
        const normal = [], spoofed = [];
        for (let i = 0; i < 21; i++) normal.push((await app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { username: `audit_ghost_${i}`, password: 'dummy' } })).statusCode);
        for (let i = 0; i < 21; i++) spoofed.push((await app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-forwarded-for': `203.0.113.${i + 1}, 198.51.100.42` }, payload: { username: `audit_ghost_${i}`, password: 'dummy' } })).statusCode);
        assert(normal.includes(429));
        assert(spoofed.every((status) => status === 401));
        assert(auditIps.includes('203.0.113.1'));
        return { sameIpRequests: 21, normalRateLimited: normal.filter((s) => s === 429).length, forgedHeaderRateLimited: spoofed.filter((s) => s === 429).length, nginxAppendedIpSimulated: true, realHttpRequests: 0 };
      } finally { await app.close(); }
    });
  } finally { api.closeAll(); }
  console.log(JSON.stringify({ completed: true, reproducedChecks: results.length, note: 'Reproduced means a security issue exists, not that the product is secure.' }));
})().catch((err) => { console.error(err); process.exitCode = 1; }).finally(cleanup);
