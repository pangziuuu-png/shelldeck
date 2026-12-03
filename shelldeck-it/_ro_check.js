// Read-only MySQL connection: the new guard blocks the review's write forms before they reach the server.
const fs = require('fs'), os = require('os'), path = require('path');
const SD = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const { Store } = require(path.join(SD, 'store'));
const { Api } = require(path.join(SD, 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
(async () => {
  const s = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'ro-')));
  s.unlock('demo-master');
  const api = new Api(s, () => undefined);
  api.saveProject({ name: 'ro', code: 'RO01' });
  const c = api.saveConnection({ id: '', envId: s.data.envs[0].id, name: 'my-ro', type: 'mysql', host: '127.0.0.1', port: ports.mysql.port, username: ports.mysql.user, jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, '');
  const { sid } = await api.openSession(c.id);
  let ok = 0, bad = 0;
  for (const q of ["SELECT 1 INTO DUMPFILE '/tmp/sd-x'", 'SET GLOBAL max_connections=200', 'SET SESSION TRANSACTION READ WRITE', "select load_file('/etc/hosts')"]) {
    try { await api.sqlRun(sid, q, 'my-ro'); console.log('NOT BLOCKED', q); bad++; } catch (e) { console.log('blocked', q, '|', e.message.slice(0, 40)); ok++; }
  }
  for (const q of ['SELECT 1 AS n', 'SET NAMES utf8mb4', 'SHOW DATABASES']) {
    try { await api.sqlRun(sid, q); console.log('ran', q); ok++; } catch (e) { console.log('WRONGLY BLOCKED', q, e.message); bad++; }
  }
  api.closeSession(sid);
  console.log(`PASS ${ok} FAIL ${bad}`);
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
