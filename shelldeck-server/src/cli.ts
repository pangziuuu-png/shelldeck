/**
 * Server-side admin commands (run inside the container):
 *   node dist/src/cli.js create-admin <username>      prompts for a password (or ADMIN_PASSWORD env)
 *   node dist/src/cli.js reset-password <username>
 *   node dist/src/cli.js create-token <name>          publish token for scripts/CI, printed once
 */
import crypto from 'node:crypto';
import readline from 'node:readline';
import { loadConfig } from './config.js';
import { migrate, pgDb } from './db.js';
import { hashPassword, newToken, sha256, weakPassword } from './auth.js';

async function ask(q: string): Promise<string> {
  if (process.env.ADMIN_PASSWORD) return process.env.ADMIN_PASSWORD;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  // Hide typed characters.
  (rl as any)._writeToOutput = (s: string) => { if (s.includes(q)) process.stdout.write(s); };
  const a = await new Promise<string>((r) => rl.question(q, r));
  rl.close();
  process.stdout.write('\n');
  return a;
}

const [cmd, arg] = process.argv.slice(2);
const db = pgDb(loadConfig().databaseUrl);
await migrate(db);
try {
  if (cmd === 'create-admin' || cmd === 'reset-password') {
    if (!arg || !/^[a-zA-Z0-9_.-]{3,32}$/.test(arg)) throw new Error('用户名 3～32 位，只能用字母、数字和 _ . -');
    const pw = await ask('密码: ');
    const weak = weakPassword(pw);
    if (weak) throw new Error(weak);
    if (!process.env.ADMIN_PASSWORD && (await ask('再输一次: ')) !== pw) throw new Error('两次输入不一致');
    if (cmd === 'create-admin') {
      await db.query(`INSERT INTO users(id, username, password_hash, role) VALUES ($1,$2,$3,'admin')`, [crypto.randomUUID(), arg, await hashPassword(pw)]);
      console.log(`管理员 ${arg} 已创建`);
    } else {
      const r = await db.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE username = $1', [arg, await hashPassword(pw)]);
      if (!r.rowCount) throw new Error('用户不存在');
      await db.query('DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = $1)', [arg]);
      console.log(`${arg} 的密码已重置，已登录的会话全部失效`);
    }
  } else if (cmd === 'create-token') {
    if (!arg) throw new Error('用法: create-token <名称>');
    const token = newToken('sdt');
    await db.query(`INSERT INTO api_tokens(id, name, token_hash, scopes) VALUES ($1,$2,$3,'{release:publish}')`, [crypto.randomUUID(), arg, sha256(token)]);
    console.log('发布令牌（只显示这一次，请保存好）:');
    console.log(token);
  } else {
    console.log('用法: create-admin <用户名> | reset-password <用户名> | create-token <名称>');
    process.exitCode = 2;
  }
} catch (e) {
  console.error(`失败: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
