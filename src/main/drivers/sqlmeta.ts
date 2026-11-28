/**
 * Catalog queries and safe SQL builders for the Navicat-style table view.
 * Identifiers are quoted per dialect; values always go through driver placeholders.
 */
export type Dialect = 'mysql' | 'pg';

export interface DbNode { name: string; system: boolean; tables: number; size?: number; children?: ObjNode[] }
export interface ObjNode { name: string; kind: 'table' | 'view' | 'function' | 'procedure'; rows?: number; size?: number; comment?: string }
export interface ColInfo { name: string; type: string; nullable: boolean; key: boolean; default: string | null; comment: string; extra: string }
export interface IdxInfo { name: string; columns: string[]; unique: boolean; primary: boolean; type: string }
export interface RowEdit { pk: Record<string, unknown>; set: Record<string, unknown> }

export const MYSQL_SYS = new Set(['information_schema', 'performance_schema', 'sys', 'mysql']);
export const PG_SYS = new Set(['pg_catalog', 'information_schema', 'pg_toast']);

export function quoteIdent(d: Dialect, s: string): string {
  if (typeof s !== 'string' || !s.length || s.length > 128 || /[\x00]/.test(s)) throw new Error(`非法的名称：${String(s).slice(0, 40)}`);
  return d === 'pg' ? `"${s.replace(/"/g, '""')}"` : `\`${s.replace(/`/g, '``')}\``;
}

export function qualified(d: Dialect, db: string, table: string) {
  return `${quoteIdent(d, db)}.${quoteIdent(d, table)}`;
}

/** Placeholder for the n-th (1-based) bound value. */
const ph = (d: Dialect, n: number) => (d === 'pg' ? `$${n}` : '?');

/**
 * Builds one UPDATE per edited row, keyed only by the primary key, so an edit can
 * never touch more than one row. Rejects edits that try to change the key columns
 * or name columns outside the table.
 */
export function buildUpdates(d: Dialect, db: string, table: string, cols: ColInfo[], edits: RowEdit[]) {
  const pkCols = cols.filter((c) => c.key).map((c) => c.name);
  if (!pkCols.length) throw new Error('这张表没有主键，不能直接编辑，请用 SQL 修改');
  const known = new Set(cols.map((c) => c.name));
  return edits.map((e) => {
    const setCols = Object.keys(e.set);
    if (!setCols.length) throw new Error('没有要修改的列');
    for (const c of setCols) {
      if (!known.has(c)) throw new Error(`列不存在：${c}`);
      if (pkCols.includes(c)) throw new Error(`不能直接修改主键列 ${c}`);
    }
    for (const k of pkCols) if (!(k in e.pk) || e.pk[k] === undefined) throw new Error(`缺少主键值：${k}`);
    if (Object.keys(e.pk).some((k) => !pkCols.includes(k))) throw new Error('主键列不匹配');
    let n = 0;
    const params: unknown[] = [];
    const sets = setCols.map((c) => { params.push(e.set[c]); return `${quoteIdent(d, c)} = ${ph(d, ++n)}`; });
    const where = pkCols.map((k) => {
      if (e.pk[k] === null) return `${quoteIdent(d, k)} IS NULL`;
      params.push(e.pk[k]);
      return `${quoteIdent(d, k)} = ${ph(d, ++n)}`;
    });
    const sql = `UPDATE ${qualified(d, db, table)} SET ${sets.join(', ')} WHERE ${where.join(' AND ')}`;
    return { sql, params, preview: previewSql(sql, params, d) };
  });
}

/** Inserts with only the columns the user filled; the rest take their defaults. */
export function buildInsert(d: Dialect, db: string, table: string, cols: ColInfo[], values: Record<string, unknown>) {
  const known = new Set(cols.map((c) => c.name));
  const names = Object.keys(values);
  if (!names.length) throw new Error('新行没有填写任何列');
  for (const c of names) if (!known.has(c)) throw new Error(`列不存在：${c}`);
  const params = names.map((c) => values[c]);
  const sql = `INSERT INTO ${qualified(d, db, table)} (${names.map((c) => quoteIdent(d, c)).join(', ')}) VALUES (${names.map((_, i) => ph(d, i + 1)).join(', ')})`;
  return { sql, params, preview: previewSql(sql, params, d) };
}

export function buildDeleteRows(d: Dialect, db: string, table: string, cols: ColInfo[], pks: Record<string, unknown>[]) {
  const pkCols = cols.filter((c) => c.key).map((c) => c.name);
  if (!pkCols.length) throw new Error('这张表没有主键，不能按行删除，请用 SQL');
  return pks.map((pk) => {
    const params: unknown[] = [];
    let n = 0;
    const where = pkCols.map((k) => {
      if (!(k in pk)) throw new Error(`缺少主键值：${k}`);
      params.push(pk[k]);
      return `${quoteIdent(d, k)} = ${ph(d, ++n)}`;
    });
    const sql = `DELETE FROM ${qualified(d, db, table)} WHERE ${where.join(' AND ')}`;
    return { sql, params, preview: previewSql(sql, params, d) };
  });
}

/** Human-readable SQL with values inlined, only for showing the user. Never executed. */
export function previewSql(sql: string, params: unknown[], d: Dialect) {
  const lit = (v: unknown) => (v === null || v === undefined ? 'NULL' : typeof v === 'number' ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
  if (d === 'pg') return sql.replace(/\$(\d+)/g, (_, i) => lit(params[Number(i) - 1]));
  let i = 0;
  return sql.replace(/\?/g, () => lit(params[i++]));
}

/**
 * The WHERE / ORDER BY boxes are free text typed by a user who already has SQL access
 * on this connection, so they are not an injection boundary. They're still checked so
 * a stray `;` can't chain a second statement past the read-only guard.
 */
export function checkFilter(where: string, order: string) {
  for (const [label, s] of [['WHERE', where], ['排序', order]] as const) {
    if (!s) continue;
    const stripped = s.replace(/'(?:[^'\\]|\\.)*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""');
    if (/;/.test(stripped)) throw new Error(`${label} 条件里不能有分号`);
    if (/--|\/\*/.test(stripped)) throw new Error(`${label} 条件里不能有注释`);
    if (/\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|TRUNCATE|GRANT|REVOKE|INTO\s+OUTFILE|COPY)\b/i.test(stripped)) throw new Error(`${label} 条件里不能有写操作关键字`);
  }
}
