import { buildApp } from './app.js';
import { loadConfig, checkDatabasePassword } from './config.js';
import { migrate, pgDb } from './db.js';
import { DiskStorage } from './storage.js';
import { SecretBox } from './secretbox.js';

const config = loadConfig();
// Local dev / e2e scripts may set ALLOW_PLACEHOLDER_DB_PASSWORD=1; deploys never do.
if (process.env.ALLOW_PLACEHOLDER_DB_PASSWORD !== '1') checkDatabasePassword(config.databaseUrl);
const db = pgDb(config.databaseUrl);

// Postgres may still be starting under docker-compose: retry the first connection for ~60 s.
for (let i = 0; ; i++) {
  try { await db.query('SELECT 1'); break; } catch (e) {
    if (i >= 30) throw e;
    console.log(`waiting for database (${(e as Error).message})`);
    await new Promise((r) => setTimeout(r, 2000));
  }
}
const applied = await migrate(db);
if (applied.length) console.log(`migrations applied: ${applied.join(', ')}`);

const box = SecretBox.fromEnv();
const app = buildApp({ db, storage: new DiskStorage(config.storageDir), config, box });
const users = (await db.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
if (!users) app.log.warn('还没有管理员账号：docker compose exec server node dist/src/cli.js create-admin <用户名>');
// Updates keep working without it; only team projects with passwords need the key.
if (!box.configured) app.log.warn('没有配置 SECRET_KEY：团队项目的密码无法保存和下载。生成方法：openssl rand -base64 32，写进 deploy/.env');

await app.listen({ port: config.port, host: config.host });
for (const sig of ['SIGTERM', 'SIGINT'] as const) process.on(sig, async () => { await app.close(); await db.close(); process.exit(0); });
