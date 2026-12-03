// Local throwaway update server for the end-to-end updater test (never the real 172.16.28.99):
// shelldeck-server app on PGlite, HTTPS on 127.0.0.1:<port> with its own self-signed cert.
// Prints "READY <port> <publishToken>" then serves until killed.
// Usage: node upd-server.mjs <port> <cert.pem> <key.pem>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
const S = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Z]:)/, '$1')), '..', 'shelldeck-server', 'dist');
const imp = (p) => import(new URL(`file:///${path.join(S, p).replace(/\\/g, '/')}`).href);
const { buildApp } = await imp('src/app.js');
const { migrate } = await imp('src/db.js');
const { DiskStorage } = await imp('src/storage.js');
const { newToken, sha256 } = await imp('src/auth.js');
const { pgliteDb } = await imp('test/helpers.js');
process.env.NODE_ENV = 'test';
const [port, certFile, keyFile] = process.argv.slice(2);
const db = await pgliteDb(); await migrate(db);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-upd-srv-'));
const app = buildApp({ db, storage: new DiskStorage(dir), config: { port: Number(port), host: '127.0.0.1', databaseUrl: '', storageDir: dir, publicUrl: `https://127.0.0.1:${port}`, trustProxy: false, sessionHours: 1, maxUploadMb: 500 } });
// Serve over HTTPS like nginx would (wrap the Fastify handler).
const https = await import('node:https');
await app.ready();
const srv = https.createServer({ cert: fs.readFileSync(certFile), key: fs.readFileSync(keyFile) }, (req, res) => app.server.emit('request', req, res));
const token = newToken('sdt');
await db.query(`INSERT INTO api_tokens(id, name, token_hash, scopes) VALUES ($1,'e2e',$2,'{release:publish}')`, [crypto.randomUUID(), sha256(token)]);
srv.listen(Number(port), '127.0.0.1', () => console.log(`READY ${port} ${token}`));
