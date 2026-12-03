/** Settings from environment variables (see deploy/.env.example). */
export interface Config {
  port: number;
  host: string;
  databaseUrl: string;
  storageDir: string;
  /** Public base URL clients use for downloads, e.g. https://update.example.com (no trailing slash). */
  publicUrl: string;
  /**
   * Trust X-Forwarded-For / -Proto from the reverse proxy (nginx in docker-compose). A number = trust
   * that many proxy hops: the client IP is then the address the nearest proxy saw, and anything a
   * client wrote into X-Forwarded-For itself is ignored. `true` would trust the whole header, which a
   * client can fake (login rate limit, audit log IP), so `true` is mapped to 1.
   */
  trustProxy: boolean | number;
  sessionHours: number;
  maxUploadMb: number;
}

/** Placeholder passwords from .env.example / docs that must never reach production. */
const PLACEHOLDER_PW = new Set(['change-me', 'changeme', 'password', 'postgres', 'shelldeck', '123456']);

/** Refuse to start when the database password is still a placeholder (deploy/.env.example ships one). */
export function checkDatabasePassword(databaseUrl: string): void {
  let pw = '';
  try { pw = decodeURIComponent(new URL(databaseUrl).password); } catch { return; }
  if (PLACEHOLDER_PW.has(pw.toLowerCase())) {
    throw new Error('数据库密码还是示例值（如 change-me），拒绝启动。请在 deploy/.env 里把 POSTGRES_PASSWORD 改成随机值（openssl rand -base64 24）后重新部署。');
  }
}

export function loadConfig(env = process.env): Config {
  const need = (k: string) => { const v = env[k]; if (!v) throw new Error(`缺少环境变量 ${k}`); return v; };
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST ?? '0.0.0.0',
    databaseUrl: need('DATABASE_URL'),
    storageDir: env.STORAGE_DIR ?? '/data/files',
    publicUrl: (env.PUBLIC_URL ?? '').replace(/\/+$/, ''),
    trustProxy: env.TRUST_PROXY === 'false' ? false : /^\d+$/.test(env.TRUST_PROXY ?? '') ? Number(env.TRUST_PROXY) : 1,
    sessionHours: Number(env.SESSION_HOURS ?? 12),
    maxUploadMb: Number(env.MAX_UPLOAD_MB ?? 500),
  };
}
