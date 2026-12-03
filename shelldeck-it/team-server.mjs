// Throwaway HTTPS server for team-e2e.js: PGlite + an admin account (admin / Admin-pass-123).
// Usage: node team-server.mjs <port> <cert.pem> <key.pem>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import https from 'node:https';
const S = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'shelldeck-server', 'dist');
const imp = (p) => import(new URL(`file:///${path.join(S, p).replace(/\\/g, '/')}`).href);
const { buildApp } = await imp('src/app.js');
const { migrate } = await imp('src/db.js');
const { DiskStorage } = await imp('src/storage.js');
const { hashPassword } = await imp('src/auth.js');
const { pgliteDb } = await imp('test/helpers.js');
const { SecretBox } = await imp('src/secretbox.js');
process.env.NODE_ENV = 'test';
const [port, certFile, keyFile] = process.argv.slice(2);
const db = await pgliteDb(); await migrate(db);
// SD_STORAGE_DIR lets pkg-e2e.js tamper with a stored file to prove the client refuses it.
const dir = process.env.SD_STORAGE_DIR || fs.mkdtempSync(path.join(os.tmpdir(), 'sd-team-srv-'));
// A real master key, as in production (SECRET_KEY): secrets are encrypted by this server.
const box = new SecretBox(crypto.randomBytes(32));
const app = buildApp({ db, box, storage: new DiskStorage(dir), config: { port: Number(port), host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: `https://127.0.0.1:${port}`, trustProxy: false, sessionHours: 1, maxUploadMb: 50 } });
// Test-only: lets the e2e read raw rows to prove nothing is stored in plaintext. Bound to 127.0.0.1.
// Test-only: Range headers seen on 工具包 downloads (pkg-e2e.js checks resume asks for the rest only).
const ranges = [];
app.addHook('onRequest', async (req) => { if (req.url.startsWith('/api/v1/packages/') && req.headers.range) ranges.push(req.headers.range); });
app.get('/__test/ranges', async () => ({ ranges }));
app.get('/__test/dump', async () => ({
  secrets: (await db.query('SELECT key, ciphertext FROM team_secrets')).rows,
  items: (await db.query('SELECT kind, key, data FROM project_items')).rows,
  log: (await db.query('SELECT action, detail FROM team_log')).rows,
  access: (await db.query('SELECT user_name, action, secrets FROM secret_access ORDER BY id')).rows,
}));
await app.ready();
await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,'admin',$2,'admin')`, [crypto.randomUUID(), await hashPassword('Admin-pass-123')]);
https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, (req, res) => app.server.emit('request', req, res))
  .listen(Number(port), '127.0.0.1', () => console.log(`READY ${port}`));
