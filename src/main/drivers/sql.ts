import mysql from 'mysql2/promise';
import pg from 'pg';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, explain, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';
import { splitStatements } from '../guard';
import { DbNode, ObjNode, ColInfo, IdxInfo, MYSQL_SYS, PG_SYS, qualified, quoteIdent, checkFilter } from './sqlmeta';
import { TableSpec } from './ddl';

export interface ResultSet {
  sql: string;
  columns: string[];
  rows: unknown[][];
  affected?: number;
  ms: number;
  truncated: boolean;
}

export interface TreeNode {
  name: string;
  kind: 'db' | 'schema' | 'table' | 'view';
  children?: TreeNode[];
}

const MAX_ROWS = 2000;

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
export function localTs(d: Date) {
  if (isNaN(d.getTime())) return String(d);
  const ms = d.getMilliseconds();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}${ms ? '.' + pad(ms, 3) : ''}`;
}

// `date` columns have no time zone; keep them as the server's literal text instead
// of a Date at local midnight, which would shift across time zones.
pg.types.setTypeParser(1082, (s: string) => s);

function cell(v: unknown): unknown {
  if (v === null || v === undefined) return null;
  // pg returns Date for timestamp/timestamptz; show it in this machine's local time,
  // matching what MySQL (dateStrings) and psql with a local TimeZone would show.
  if (v instanceof Date) return localTs(v);
  if (Buffer.isBuffer(v)) return `<二进制 ${v.length} 字节>`;
  if (typeof v === 'bigint') return v.toString();
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

export class SqlSession {
  private my?: mysql.Connection;
  private pgc?: pg.Client;
  private ep!: Endpoint;
  version = '';

  constructor(private store: Store, readonly conn: Connection) {}

  get dialect() {
    return this.conn.type === 'pg' ? 'pg' : 'mysql';
  }
  get hops() {
    return this.ep?.hops ?? [];
  }

  /**
   * PostgreSQL: the database this client is connected to. One PG connection sees one database
   * (each has its own schemas, usually all called `public`), so switching means reconnecting.
   * Starts as the connection's database, or `initialDb` (last used), or `postgres`.
   */
  pgDb?: string;
  /** Password read once at open() so switching databases doesn't need the vault again (askPassword). */
  private pgPassword = '';

  /** PG databases on the server this account may connect to (template0/1 left out). */
  async pgDatabases(): Promise<{ name: string; size?: number; current: boolean; canConnect: boolean }[]> {
    if (!this.pgc) return [];
    const r = await this.pgc.query(
      `SELECT d.datname AS name, has_database_privilege(d.datname, 'CONNECT') AS ok,
              CASE WHEN has_database_privilege(d.datname, 'CONNECT') THEN pg_database_size(d.datname) END AS sz
         FROM pg_database d WHERE NOT d.datistemplate AND d.datallowconn ORDER BY d.datname`);
    return r.rows.map((x: any) => ({ name: x.name, size: x.sz != null ? Number(x.sz) : undefined, current: x.name === this.pgDb, canConnect: !!x.ok }));
  }

  /** Reconnect this session to another PG database (same host, user, TLS, tunnel, read-only). */
  async switchDatabase(db: string) {
    if (this.dialect !== 'pg') throw new Error('只有 PostgreSQL 需要切换数据库');
    if (!db || db.length > 63) throw new Error('数据库名不对');
    if (db === this.pgDb && this.pgc) return;
    const next = await this.pgConnect(db);
    const old = this.pgc;
    this.pgc = next;
    this.pgDb = db;
    old?.end().catch(() => undefined);
  }

  private async pgConnect(database: string): Promise<pg.Client> {
    const c = this.conn;
    const cl = new pg.Client({
      host: this.ep.host,
      port: this.ep.port,
      user: c.username,
      password: this.pgPassword,
      database,
      ssl: tlsOptions(this.store, c) ?? false,
      connectionTimeoutMillis: 10000,
      application_name: 'ShellDeck',
    });
    cl.on('error', () => undefined);
    try {
      await cl.connect();
      if (c.readOnly) await cl.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
    } catch (e) {
      cl.end().catch(() => undefined);
      throw new Error(`连接数据库 ${database} 失败：${explain(e)}`);
    }
    return cl;
  }

  async open(initialDb?: string) {
    const c = this.conn;
    this.ep = await endpointFor(this.store, c);
    const password = this.store.getSecret('passwords', c.id) ?? '';
    this.pgPassword = password;
    const ssl = tlsOptions(this.store, c);
    try {
      if (this.dialect === 'mysql') {
        this.my = await mysql.createConnection({
          host: this.ep.host,
          port: this.ep.port,
          user: c.username,
          password,
          database: c.database || undefined,
          ssl: ssl as any,
          connectTimeout: 10000,
          multipleStatements: false,
          dateStrings: true,
          supportBigNumbers: true,
          bigNumberStrings: true,
        });
        const [r] = await this.my.query('SELECT VERSION() AS v');
        this.version = `MySQL ${(r as any)[0].v}`;
        if (c.readOnly) await this.my.query('SET SESSION TRANSACTION READ ONLY');
      } else {
        // The configured database wins; otherwise the last one used here; otherwise `postgres`.
        // A remembered database that's gone (dropped, no CONNECT) falls back instead of failing.
        const first = c.database || initialDb || 'postgres';
        try {
          this.pgc = await this.pgConnect(first);
          this.pgDb = first;
        } catch (e) {
          if (c.database || first === 'postgres') throw e;
          this.pgc = await this.pgConnect('postgres');
          this.pgDb = 'postgres';
        }
        const r = await this.pgc.query('SHOW server_version');
        this.version = `PostgreSQL ${r.rows[0].server_version}`;
        void ssl;
      }
    } catch (e) {
      this.close();
      throw new Error(`${this.dialect === 'pg' ? 'PostgreSQL' : 'MySQL'}：${explain(e)}`);
    }
  }

  /** Runs each statement separately so results map 1:1 to statements. */
  async run(text: string): Promise<ResultSet[]> {
    const out: ResultSet[] = [];
    for (const sql of splitStatements(text)) out.push(await this.runOne(sql));
    return out;
  }

  private async runOne(sql: string): Promise<ResultSet> {
    const t0 = Date.now();
    if (this.my) {
      const [rows, fields] = await this.my.query({ sql, rowsAsArray: true });
      const ms = Date.now() - t0;
      if (!Array.isArray(rows)) return { sql, columns: [], rows: [], affected: (rows as any).affectedRows, ms, truncated: false };
      const all = rows as unknown[][];
      return {
        sql,
        columns: (fields ?? []).map((f: any) => f.name),
        rows: all.slice(0, MAX_ROWS).map((r) => r.map(cell)),
        ms,
        truncated: all.length > MAX_ROWS,
      };
    }
    const r = await this.pgc!.query({ text: sql, rowMode: 'array' });
    const ms = Date.now() - t0;
    if (!r.fields?.length) return { sql, columns: [], rows: [], affected: r.rowCount ?? 0, ms, truncated: false };
    return {
      sql,
      columns: r.fields.map((f) => f.name),
      rows: (r.rows as unknown[][]).slice(0, MAX_ROWS).map((row) => row.map(cell)),
      ms,
      truncated: r.rows.length > MAX_ROWS,
    };
  }

  async tree(): Promise<TreeNode[]> {
    if (this.my) {
      const [dbs] = await this.my.query({
        sql: "SELECT schema_name FROM information_schema.schemata WHERE schema_name NOT IN ('information_schema','performance_schema','sys','mysql') ORDER BY 1",
        rowsAsArray: true,
      });
      const [tabs] = await this.my.query({
        sql: "SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('information_schema','performance_schema','sys','mysql') ORDER BY 1, 2",
        rowsAsArray: true,
      });
      return (dbs as string[][]).map(([db]) => ({
        name: db,
        kind: 'db',
        children: (tabs as string[][])
          .filter((t) => t[0] === db)
          .map((t) => ({ name: t[1], kind: t[2] === 'VIEW' ? 'view' : 'table' })),
      }));
    }
    const r = await this.pgc!.query(
      "SELECT table_schema, table_name, table_type FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema') ORDER BY 1, 2",
    );
    const schemas = [...new Set(r.rows.map((x) => x.table_schema as string))];
    return schemas.map((s) => ({
      name: s,
      kind: 'schema',
      children: r.rows
        .filter((x) => x.table_schema === s)
        .map((x) => ({ name: x.table_name, kind: x.table_type === 'VIEW' ? 'view' : 'table' })),
    }));
  }

  // ---------- Navicat-style catalog ----------

  private async q(sql: string, params: unknown[] = []): Promise<any[]> {
    if (this.my) {
      const [rows] = await this.my.query(sql, params);
      return rows as any[];
    }
    const r = await this.pgc!.query(sql, params as any[]);
    return r.rows;
  }

  /** Databases (MySQL) or schemas (PG) with table counts. Errors are reported, not swallowed. */
  async databases(): Promise<DbNode[]> {
    try {
      if (this.my) {
        // SHOW DATABASES only lists what this account can see, which is what the user can open.
        const dbs = (await this.q('SHOW DATABASES')).map((r) => r.Database ?? Object.values(r)[0]) as string[];
        const stats = await this.q("SELECT table_schema AS s, COUNT(*) AS n, SUM(data_length + index_length) AS sz FROM information_schema.tables GROUP BY table_schema").catch(() => []);
        const by = new Map(stats.map((r: any) => [r.s ?? r.TABLE_SCHEMA, r]));
        return dbs.map((d) => ({ name: d, system: MYSQL_SYS.has(d), tables: Number(by.get(d)?.n ?? 0), size: by.get(d)?.sz != null ? Number(by.get(d).sz) : undefined }));
      }
      const rows = await this.q(
        `SELECT n.nspname AS name, COUNT(c.oid) FILTER (WHERE c.relkind IN ('r','p','v','m')) AS n,
                SUM(pg_total_relation_size(c.oid)) FILTER (WHERE c.relkind IN ('r','p','m')) AS sz
           FROM pg_namespace n LEFT JOIN pg_class c ON c.relnamespace = n.oid
          WHERE n.nspname NOT LIKE 'pg_temp%' AND n.nspname NOT LIKE 'pg_toast_temp%'
          GROUP BY n.nspname ORDER BY n.nspname`);
      return rows.map((r) => ({ name: r.name, system: PG_SYS.has(r.name), tables: Number(r.n ?? 0), size: r.sz != null ? Number(r.sz) : undefined }));
    } catch (e: any) {
      throw new Error(`读取库列表失败：${e.message}（账号可能没有权限）`);
    }
  }

  async objects(db: string): Promise<ObjNode[]> {
    try {
      if (this.my) {
        const t = await this.q('SELECT table_name AS name, table_type AS type, table_rows AS r, data_length + index_length AS sz, table_comment AS c FROM information_schema.tables WHERE table_schema = ? ORDER BY table_name', [db]);
        const f = await this.q('SELECT routine_name AS name, routine_type AS type FROM information_schema.routines WHERE routine_schema = ? ORDER BY routine_name', [db]).catch(() => []);
        return [
          ...t.map((r: any) => ({ name: r.name ?? r.TABLE_NAME, kind: (r.type ?? r.TABLE_TYPE) === 'VIEW' ? 'view' as const : 'table' as const, rows: r.r != null ? Number(r.r) : undefined, size: r.sz != null ? Number(r.sz) : undefined, comment: r.c || undefined })),
          ...f.map((r: any) => ({ name: r.name ?? r.ROUTINE_NAME, kind: (r.type ?? r.ROUTINE_TYPE) === 'PROCEDURE' ? 'procedure' as const : 'function' as const })),
        ];
      }
      const t = await this.q(
        `SELECT c.relname AS name, c.relkind AS k, c.reltuples AS r, pg_total_relation_size(c.oid) AS sz, obj_description(c.oid) AS cm
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = $1 AND c.relkind IN ('r','p','v','m') ORDER BY c.relname`, [db]);
      const f = await this.q(
        `SELECT p.proname AS name, p.prokind AS k FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = $1 ORDER BY p.proname`, [db]).catch(() => []);
      return [
        ...t.map((r: any) => ({ name: r.name, kind: r.k === 'v' || r.k === 'm' ? 'view' as const : 'table' as const, rows: Number(r.r) >= 0 ? Math.round(Number(r.r)) : undefined, size: r.k === 'v' ? undefined : Number(r.sz), comment: r.cm || undefined })),
        ...f.map((r: any) => ({ name: r.name, kind: r.k === 'p' ? 'procedure' as const : 'function' as const })),
      ];
    } catch (e: any) {
      throw new Error(`读取 ${db} 的表失败：${e.message}`);
    }
  }

  async columns(db: string, table: string): Promise<ColInfo[]> {
    if (this.my) {
      const r = await this.q(
        'SELECT column_name AS n, column_type AS t, is_nullable AS nl, column_key AS k, column_default AS d, column_comment AS c, extra AS x FROM information_schema.columns WHERE table_schema = ? AND table_name = ? ORDER BY ordinal_position', [db, table]);
      return r.map((c: any) => ({ name: c.n ?? c.COLUMN_NAME, type: c.t ?? c.COLUMN_TYPE, nullable: (c.nl ?? c.IS_NULLABLE) === 'YES', key: (c.k ?? c.COLUMN_KEY) === 'PRI', default: c.d ?? c.COLUMN_DEFAULT ?? null, comment: c.c ?? c.COLUMN_COMMENT ?? '', extra: c.x ?? c.EXTRA ?? '' }));
    }
    const r = await this.q(
      `SELECT a.attname AS n, format_type(a.atttypid, a.atttypmod) AS t, NOT a.attnotnull AS nl,
              COALESCE(a.attnum = ANY(i.indkey), false) AS k, pg_get_expr(d.adbin, d.adrelid) AS d, col_description(c.oid, a.attnum) AS c,
              CASE WHEN a.attidentity <> '' THEN 'identity' ELSE '' END AS x
         FROM pg_attribute a
         JOIN pg_class c ON c.oid = a.attrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         LEFT JOIN pg_index i ON i.indrelid = c.oid AND i.indisprimary
         LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
        WHERE n.nspname = $1 AND c.relname = $2 AND a.attnum > 0 AND NOT a.attisdropped
        ORDER BY a.attnum`, [db, table]);
    return r.map((c: any) => ({ name: c.n, type: c.t, nullable: !!c.nl, key: !!c.k, default: c.d ?? null, comment: c.c ?? '', extra: c.x ?? '' }));
  }

  async indexes(db: string, table: string): Promise<IdxInfo[]> {
    if (this.my) {
      const r = await this.q('SELECT index_name AS n, column_name AS c, non_unique AS u, index_type AS t, seq_in_index AS s FROM information_schema.statistics WHERE table_schema = ? AND table_name = ? ORDER BY index_name, seq_in_index', [db, table]);
      const m = new Map<string, IdxInfo>();
      for (const x of r as any[]) {
        const name = x.n ?? x.INDEX_NAME;
        const it: IdxInfo = m.get(name) ?? { name, columns: [] as string[], unique: Number(x.u ?? x.NON_UNIQUE) === 0, primary: name === 'PRIMARY', type: x.t ?? x.INDEX_TYPE };
        it.columns.push(x.c ?? x.COLUMN_NAME);
        m.set(name, it);
      }
      return [...m.values()];
    }
    const r = await this.q(
      `SELECT ic.relname AS n, i.indisunique AS u, i.indisprimary AS p, am.amname AS t,
              ARRAY(SELECT pg_get_indexdef(i.indexrelid, k + 1, true) FROM generate_subscripts(i.indkey, 1) k ORDER BY k) AS cols
         FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class c ON c.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace JOIN pg_am am ON am.oid = ic.relam
        WHERE n.nspname = $1 AND c.relname = $2 ORDER BY ic.relname`, [db, table]);
    return r.map((x: any) => ({ name: x.n, columns: x.cols, unique: x.u, primary: x.p, type: x.t }));
  }

  async ddl(db: string, table: string): Promise<string> {
    if (this.my) {
      const r = await this.q(`SHOW CREATE TABLE ${qualified('mysql', db, table)}`);
      const row = r[0] ?? {};
      return row['Create Table'] ?? row['Create View'] ?? Object.values(row)[1] ?? '';
    }
    // PG has no SHOW CREATE TABLE; reconstruct the common parts from the catalog.
    const cols = await this.columns(db, table);
    const idx = await this.indexes(db, table);
    const q = (s: string) => quoteIdent('pg', s);
    const lines = cols.map((c) => `  ${q(c.name)} ${c.type}${c.nullable ? '' : ' NOT NULL'}${c.default != null ? ` DEFAULT ${c.default}` : ''}`);
    const pk = cols.filter((c) => c.key).map((c) => q(c.name));
    if (pk.length) lines.push(`  PRIMARY KEY (${pk.join(', ')})`);
    let out = `CREATE TABLE ${q(db)}.${q(table)} (\n${lines.join(',\n')}\n);`;
    const defs = await this.q(`SELECT indexdef FROM pg_indexes WHERE schemaname = $1 AND tablename = $2 AND indexname NOT IN (SELECT conname FROM pg_constraint WHERE contype = 'p')`, [db, table]);
    for (const d of defs) out += `\n${d.indexdef};`;
    for (const c of cols) if (c.comment) out += `\nCOMMENT ON COLUMN ${q(db)}.${q(table)}.${q(c.name)} IS '${c.comment.replace(/'/g, "''")}';`;
    void idx;
    return out;
  }

  /** One page of table data. Filters are checked by checkFilter; identifiers are quoted. */
  async tableData(db: string, table: string, opts: { where?: string; order?: string; page: number; size: number }) {
    const d = this.dialect;
    const size = Math.min(Math.max(1, Math.floor(opts.size)), 1000);
    const page = Math.max(1, Math.floor(opts.page));
    checkFilter(opts.where ?? '', opts.order ?? '');
    const from = qualified(d, db, table);
    const where = opts.where?.trim() ? ` WHERE ${opts.where.trim()}` : '';
    const order = opts.order?.trim() ? ` ORDER BY ${opts.order.trim()}` : '';
    const t0 = Date.now();
    const rs = await this.runOne(`SELECT * FROM ${from}${where}${order} LIMIT ${size} OFFSET ${(page - 1) * size}`);
    // Exact count can be slow on huge tables; cap the wait.
    let total: number | undefined;
    try {
      const c = await Promise.race([
        this.q(`SELECT COUNT(*) AS n FROM ${from}${where}`),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000)),
      ]);
      total = Number((c as any[])[0]?.n ?? (c as any[])[0]?.count);
    } catch {
      total = undefined;
    }
    return { ...rs, total, page, size, ms: Date.now() - t0 };
  }

  /** Runs built statements in one transaction; all succeed or none apply. */
  async applyWrites(stmts: { sql: string; params: unknown[] }[]) {
    const affected: number[] = [];
    if (this.my) {
      await this.my.beginTransaction();
      try {
        for (const s of stmts) {
          const [r] = await this.my.execute(s.sql, s.params as any[]);
          affected.push((r as any).affectedRows ?? 0);
        }
        if (affected.some((n) => n > 1)) throw new Error('某条语句影响了多于 1 行，已回滚');
        await this.my.commit();
      } catch (e) {
        await this.my.rollback().catch(() => undefined);
        throw e;
      }
      return affected;
    }
    await this.pgc!.query('BEGIN');
    try {
      for (const s of stmts) {
        const r = await this.pgc!.query(s.sql, s.params as any[]);
        affected.push(r.rowCount ?? 0);
      }
      if (affected.some((n) => n > 1)) throw new Error('某条语句影响了多于 1 行，已回滚');
      await this.pgc!.query('COMMIT');
    } catch (e) {
      await this.pgc!.query('ROLLBACK').catch(() => undefined);
      throw e;
    }
    return affected;
  }

  /** Loads an existing table into the designer's structure, for "design table". */
  async tableSpec(db: string, table: string): Promise<TableSpec> {
    const cols = await this.columns(db, table);
    const idx = (await this.indexes(db, table)).filter((i) => !i.primary);
    let comment = '', engine: string | undefined, collation: string | undefined;
    if (this.my) {
      const r = await this.q('SELECT table_comment AS c, engine AS e, table_collation AS co FROM information_schema.tables WHERE table_schema = ? AND table_name = ?', [db, table]);
      comment = r[0]?.c ?? r[0]?.TABLE_COMMENT ?? '';
      engine = r[0]?.e ?? r[0]?.ENGINE;
      collation = r[0]?.co ?? r[0]?.TABLE_COLLATION;
    } else {
      const r = await this.q(`SELECT obj_description(c.oid) AS c FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relname = $2`, [db, table]);
      comment = r[0]?.c ?? '';
    }
    return {
      name: table, comment, engine, collation, charset: collation?.split('_')[0],
      columns: cols.map((c) => {
        // "varchar(32)" / "decimal(5,2)" / "int unsigned" / "character varying(32)"
        const m = /^([a-z ]+?)(?:\(([^)]*)\))?(\s+unsigned)?$/i.exec(c.type.trim());
        let type = (m?.[1] ?? c.type).trim().toUpperCase();
        if (type === 'CHARACTER VARYING') type = 'VARCHAR';
        if (type === 'CHARACTER') type = 'CHAR';
        if (type === 'TIMESTAMP WITHOUT TIME ZONE') type = 'TIMESTAMP';
        if (type === 'TIMESTAMP WITH TIME ZONE') type = 'TIMESTAMPTZ';
        if (type === 'INT' && this.dialect === 'pg') type = 'INTEGER';
        const autoInc = /auto_increment/i.test(c.extra) || c.extra === 'identity' || /^nextval\(/i.test(c.default ?? '');
        let def = autoInc ? undefined : c.default ?? undefined;
        // PG shows defaults as typed expressions, e.g. 'ONLINE'::character varying.
        if (def && this.dialect === 'pg') def = def.replace(/::[a-z ]+(\[\])?$/i, '');
        if (def && this.dialect === 'mysql' && !/^(CURRENT_TIMESTAMP|NULL|-?\d)/i.test(def)) def = `'${def.replace(/'/g, "''")}'`;
        return { name: c.name, origName: c.name, type, length: m?.[2]?.replace(/\s/g, '') ?? '', notNull: !c.nullable, pk: c.key, autoInc, default: def, comment: c.comment };
      }),
      indexes: idx.map((i) => ({ name: i.name, columns: i.columns, unique: i.unique })),
    };
  }

  /** Runs DDL statements one by one (MySQL DDL auto-commits, so no transaction). */
  async runDdl(stmts: string[]) {
    for (const s of stmts) await this.runOne(s);
  }

  close() {
    this.my?.end().catch(() => undefined);
    this.pgc?.end().catch(() => undefined);
    this.ep?.tunnel?.close();
  }
}
