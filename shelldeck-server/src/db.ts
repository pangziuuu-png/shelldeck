import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

/** Minimal query interface so tests can run on PGlite (in-process Postgres) and prod on node-postgres. */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[]; rowCount: number }>;
  /** Run a multi-statement script without parameters (migrations). */
  exec(sql: string): Promise<void>;
  /** Run fn in a transaction; the callback gets a Db bound to the same connection. */
  tx<T>(fn: (db: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// bigint columns (size, counts) as JS numbers: file sizes stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export function pgDb(url: string): Db {
  const pool = new pg.Pool({ connectionString: url, max: 10 });
  type Q = { query: (sql: string, params?: any[]) => Promise<pg.QueryResult> };
  const ops = (c: Q) => ({
    async query(sql: string, params?: unknown[]) { const r = await c.query(sql, params as any[]); return { rows: r.rows, rowCount: r.rowCount ?? 0 }; },
    async exec(sql: string) { await c.query(sql); },
  });
  return {
    ...ops(pool),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const inner: Db = { ...ops(c), tx: (f) => f(inner), close: async () => {} };
        const r = await fn(inner);
        await c.query('COMMIT');
        return r;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    },
    close: () => pool.end(),
  };
}

const MIG_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations');

/** Apply pending NNN_*.sql migrations in order, each in its own transaction. */
export async function migrate(db: Db): Promise<number[]> {
  await db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
  const done = new Set((await db.query<{ version: number }>('SELECT version FROM schema_migrations')).rows.map((r) => r.version));
  const applied: number[] = [];
  for (const f of fs.readdirSync(MIG_DIR).filter((x) => /^\d+_.*\.sql$/.test(x)).sort()) {
    const v = Number(f.split('_')[0]);
    if (done.has(v)) continue;
    // schema_migrations was created above (bootstrap), so skip its definition inside the file.
    const sql = fs.readFileSync(path.join(MIG_DIR, f), 'utf8').replace(/CREATE TABLE schema_migrations \([^;]*\);/, '');
    await db.tx(async (t) => {
      await t.exec(sql);
      await t.query('INSERT INTO schema_migrations(version) VALUES ($1)', [v]);
    });
    applied.push(v);
  }
  return applied;
}
