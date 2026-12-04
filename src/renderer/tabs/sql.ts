import { h, clear, call, toast, guarded, ApiError, fmtTime, fmtBytes, modal, contextMenu } from '../util';
import { S, Conn } from '../state';
import { pickCommand } from '../commandPicker';
import { split } from '../splitter';
import { designTable } from '../tableDesigner';
import { icon, type IconName } from '../icons';
import { connBar, barIcon, barBtn, roBar } from '../connBar';

interface ResultSet { sql: string; columns: string[]; rows: unknown[][]; affected?: number; ms: number; truncated: boolean }
interface DbNode { name: string; system: boolean; tables: number; size?: number }
interface ObjNode { name: string; kind: 'table' | 'view' | 'function' | 'procedure'; rows?: number; size?: number; comment?: string }
interface ColInfo { name: string; type: string; nullable: boolean; key: boolean; default: string | null; comment: string; extra: string }
interface IdxInfo { name: string; columns: string[]; unique: boolean; primary: boolean; type: string }
interface Page extends ResultSet { total?: number; page: number; size: number }

function csvCell(v: unknown) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const wan = (n?: number) => (n === undefined ? '' : n >= 1e8 ? `${(n / 1e8).toFixed(1)} 亿` : n >= 1e4 ? `${Math.round(n / 1e4)} 万` : n.toLocaleString('en-US'));
const KIND_ICON: Record<string, IconName> = { table: 'table', view: 'eye', function: 'fn', procedure: 'fn' };
/** Tree twisty: line chevron, or an empty slot of the same width. */
const twisty = (open?: boolean) => h('span', { class: 'tw' }, open === undefined ? null : icon(open ? 'chev-d' : 'chev'));
const ic = (n: IconName) => h('span', { class: 'ti' }, icon(n));

function downloadCsv(name: string, cols: string[], rows: unknown[][]) {
  // BOM so Excel opens UTF-8 Chinese correctly.
  const csv = '﻿' + [cols, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })), download: `${name}-${Date.now()}.csv` }) as HTMLAnchorElement;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/**
 * Light SQL formatter for the 格式化 button: one clause per line, keywords upper-cased. String
 * literals, quoted identifiers and comments are left untouched.
 */
export function formatSql(sql: string): string {
  const KW = ['select', 'from', 'where', 'and', 'or', 'order by', 'group by', 'having', 'limit', 'offset', 'left join', 'right join', 'inner join', 'join', 'on', 'union all', 'union', 'insert into', 'values', 'update', 'set', 'delete from', 'as', 'desc', 'asc', 'in', 'is', 'null', 'not', 'like', 'between', 'distinct', 'count'];
  const BREAK = new Set(['from', 'where', 'order by', 'group by', 'having', 'limit', 'left join', 'right join', 'inner join', 'join', 'union', 'union all', 'values', 'set']);
  const INDENT = new Set(['and', 'or', 'on']);
  // Split into protected pieces (strings, quoted names, comments) and code.
  const parts = sql.match(/'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|--[^\n]*|\/\*[\s\S]*?\*\/|[^'"`-]+|-/g) ?? [sql];
  const kwRe = new RegExp(`\\b(${KW.map((k) => k.replace(' ', '\\s+')).join('|')})\\b`, 'gi');
  const out = parts.map((p) => {
    if (/^['"`]|^--|^\/\*/.test(p)) return p;
    return p.replace(/\s+/g, ' ').replace(kwRe, (m) => {
      const k = m.toLowerCase().replace(/\s+/g, ' ');
      const up = k.toUpperCase();
      if (BREAK.has(k)) return `\n${up}`;
      if (INDENT.has(k)) return `\n  ${up}`;
      return up;
    });
  }).join('');
  return out.replace(/;\s*/g, ';\n').replace(/[ \t]+\n/g, '\n').replace(/\n{2,}/g, '\n').trim();
}

export class SqlTab {
  el: HTMLElement;
  private sid?: string;
  private tree = h('div', { class: 'sq-tree lst', role: 'listbox', 'aria-label': '表' });
  private treeBox: HTMLElement;
  private body = h('div', { class: 'sq-body' });
  private dbSel!: HTMLSelectElement;
  /** PostgreSQL database picker (above the schema picker); unused for MySQL. */
  private pgSel!: HTMLSelectElement;
  private pgDbs: { name: string; size?: number; current: boolean; canConnect: boolean }[] = [];
  /** The PG database this session is connected to. */
  private pgDb?: string;
  private get isPg() { return this.conn.type === 'pg'; }
  private get lastDbKey() { return `sd.sql.pgdb.${this.conn.id}`; }
  private get lastSchemaKey() { return `sd.sql.pgschema.${this.conn.id}.${this.pgDb ?? ''}`; }
  private filterIn!: HTMLInputElement;
  /** The database the list shows; queries run against it (USE / search_path) when it isn't the default. */
  private curDb?: string;
  /** The single query editor (design: no inner tabs) and its entry points. */
  private q!: { editor: HTMLTextAreaElement; exec: (sql: string) => Promise<void>; set: (sql: string, run?: boolean) => void; stat: HTMLElement; paint: () => void };
  /**
   * Several queries (user request 2026-11-30, 「新增查询」). One editor and one lower area are shared;
   * each query keeps its own SQL, result node, open table and stat line, swapped in on switch.
   * The strip of query tabs only shows when there are two or more.
   */
  private queries: { id: number; sql: string; results: HTMLElement; tableView?: TableView; selTable?: string; stat: string }[] = [];
  private curQ = 0;
  private qSeq = 0;
  private qTabs = h('div', { class: 'subtabs sq-qtabs', role: 'tablist', 'aria-label': '查询' });
  private status = h('span', { class: 'cb-srv' }, '连接中…');
  private dbs: DbNode[] = [];
  private objs = new Map<string, ObjNode[]>();
  private cols = new Map<string, ColInfo[]>();
  private filter = '';
  /** Lower half: query results, or the open table's grid. */
  private lower = h('div', { class: 'sq-lower' });
  /** Result node of the current query (each query has its own; see `queries`). */
  private results: HTMLElement = h('div', { class: 'results' });
  private tableView?: TableView;
  private treeErr?: string;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    // Design (2026-11-30): a database picker on top, then a flat list of tables (with row counts),
    // 视图, 函数 / 过程. A filter box shows only when the list is long.
    this.dbSel = h('select', { class: 'in', 'aria-label': this.isPg ? '模式' : '数据库', onchange: () => this.pickDb(this.dbSel.value) }) as HTMLSelectElement;
    // PostgreSQL only: a server holds several databases, each with its own schemas (all usually
    // called `public`), and one connection sees one database — so switching reconnects.
    this.pgSel = h('select', { class: 'in', 'aria-label': '数据库', onchange: () => this.pickPgDb(this.pgSel.value) }) as HTMLSelectElement;
    this.filterIn = h('input', { class: 'in', placeholder: '筛选表…', hidden: true, oninput: (e: any) => { this.filter = e.target.value.trim().toLowerCase(); this.drawTree(); } }) as HTMLInputElement;
    this.treeBox = h('div', { class: 'sq-left dbtree' },
      h('div', { class: 'hd' },
        this.isPg && h('div', { class: 'sq-pick' }, h('label', null, '数据库'), this.pgSel),
        this.isPg ? h('div', { class: 'sq-pick' }, h('label', null, '模式'), this.dbSel) : this.dbSel,
        this.filterIn),
      this.tree);
    const right = h('div', { class: 'sq-right' }, this.body);
    const row = h('div', { class: 'sq-main' });
    split(row, this.treeBox, right, { axis: 'x', key: 'sql.tree', sized: 'a', def: 270, min: 160, max: () => Math.max(200, row.clientWidth - 360) });
    // Header strip (2026-11-30 redesign): connection facts on the left, server version and
    // 刷新库表 on the right. It replaces the bottom status bar.
    const bar = connBar(conn, [this.status, barIcon('refresh', '刷新库表', () => this.reload())]);
    this.el = h('div', { class: 'pane sql-pane2 conn' }, bar, roBar(conn), row);
    clear(this.tree, h('div', { class: 'd', style: { padding: '10px' } }, '连接中…'));
    this.newQuery();
    this.connect();
  }

  focus() {
    this.q?.editor.focus();
  }

  dispose() {
    this.tableView?.dispose();
    if (this.sid) call('closeSession', this.sid);
  }

  private async connect() {
    try {
      // PG without a configured database: reopen the one used last time on this connection.
      const lastDb = this.isPg && !this.conn.database ? localStorage.getItem(this.lastDbKey) ?? undefined : undefined;
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id, 120, 32, undefined, lastDb);
      this.sid = r.sid;
      if (this.isPg) this.pgDb = await call<string>('sqlPgCurrent', this.sid);
      this.onTitle?.('ok');
      // Jump hosts, TLS and read-only are tags in the header strip already; show the server version.
      clear(this.status, r.info);
      this.status.title = [r.info, r.hops.length ? `经 ${r.hops.join(' → ')}` : '', this.conn.tls?.enabled ? `TLS · ${this.conn.tls.verify}` : ''].filter(Boolean).join(' · ');
      await this.reload();
    } catch (e: any) {
      this.onTitle?.('warn');
      clear(this.tree, h('div', { class: 'r', style: { padding: '10px', lineHeight: '1.6' } }, e.message), h('button', { class: 'btn', style: { margin: '0 10px' }, onclick: () => this.connect() }, '重新连接'));
    }
  }

  // ---------- object tree ----------
  private async reload() {
    if (!this.sid) return;
    this.objs.clear();
    this.cols.clear();
    this.treeErr = undefined;
    if (this.isPg) {
      this.pgDbs = await call<typeof this.pgDbs>('sqlPgDatabases', this.sid).catch(() => []);
      // First time, no database configured, landed on the maintenance db `postgres`: if there's exactly
      // one business database, go there (what the user meant). With several, they pick.
      if (!this.conn.database && this.pgDb === 'postgres' && !localStorage.getItem(this.lastDbKey)) {
        const biz = this.pgDbs.filter((d) => d.canConnect && d.name !== 'postgres');
        if (biz.length === 1) { await this.switchPg(biz[0].name, false); return; }
      }
      this.drawPgSel();
    }
    try {
      this.dbs = await call<DbNode[]>('sqlDatabases', this.sid);
    } catch (e: any) {
      this.dbs = [];
      this.treeErr = e.message;
    }
    if (!this.curDb || !this.dbs.some((d) => d.name === this.curDb)) {
      const remembered = this.isPg ? localStorage.getItem(this.lastSchemaKey) : null;
      const want = (this.isPg ? remembered || 'public' : this.conn.database) || undefined;
      // A schema with tables beats an empty `public` (common: everything lives in a business schema).
      const hasTables = (n?: string) => !!n && (this.dbs.find((d) => d.name === n)?.tables ?? 0) > 0;
      const firstFull = this.dbs.find((d) => !d.system && d.tables > 0)?.name;
      const pick = this.isPg && !remembered && !hasTables(want) && firstFull ? firstFull : want;
      this.curDb = (this.dbs.find((d) => d.name === pick) ?? this.dbs.find((d) => !d.system) ?? this.dbs[0])?.name;
      if (this.isPg && this.curDb && this.curDb !== 'public' && this.sid) await call('sqlRun', this.sid, this.useStmt(this.curDb)).catch(() => undefined);
    }
    this.drawDbSel();
    if (this.curDb) await this.loadObjs(this.curDb);
    this.drawTree();
  }

  /** Database picker: user databases first, system ones in their own group. */
  private drawDbSel() {
    const opt = (d: DbNode) => h('option', { value: d.name, selected: d.name === this.curDb || undefined }, d.system ? d.name : `${d.name}${d.tables ? `（${d.tables} 张表）` : ''}`);
    const user = this.dbs.filter((d) => !d.system), sys = this.dbs.filter((d) => d.system);
    clear(this.dbSel, ...user.map(opt), sys.length ? h('optgroup', { label: '系统库' }, ...sys.map(opt)) : null);
    this.dbSel.title = this.curDb ?? '';
  }

  /** PG database picker, with sizes; databases this account can't CONNECT to are shown disabled. */
  private drawPgSel() {
    const list = this.pgDbs.length ? this.pgDbs : this.pgDb ? [{ name: this.pgDb, current: true, canConnect: true } as (typeof this.pgDbs)[number]] : [];
    clear(this.pgSel, ...list.map((d) => h('option', { value: d.name, selected: d.name === this.pgDb || undefined, disabled: !d.canConnect || undefined },
      `${d.name}${d.size != null ? `（${fmtBytes(d.size)}）` : ''}${d.canConnect ? '' : '（无权限）'}`)));
    this.pgSel.title = this.pgDb ?? '';
  }

  private async pickPgDb(db: string) {
    if (db === this.pgDb) return;
    await this.switchPg(db, true);
  }

  /** Reconnect to another PG database and reload the schema list; the editor text stays. */
  private async switchPg(db: string, remember: boolean) {
    if (!this.sid) return;
    const before = this.pgDb;
    clear(this.tree, h('div', { class: 'd', style: { padding: '10px' } }, `正在切换到 ${db}…`));
    try {
      const r = await call<{ db: string }>('sqlPgSwitch', this.sid, db);
      this.pgDb = r.db;
      if (remember || !this.conn.database) localStorage.setItem(this.lastDbKey, r.db);
    } catch (e: any) {
      toast(e.message, 'err');
      this.pgDb = before;
      this.drawPgSel();
      this.drawTree();
      return;
    }
    // Different database: different schemas and tables. Close the open table (it belonged to the old one).
    this.curDb = undefined;
    this.selTable = undefined;
    this.tableView?.dispose();
    this.tableView = undefined;
    this.showBelow(null);
    await this.reload();
    toast(`已切换到数据库 ${db}`, 'ok');
  }

  private async pickDb(db: string) {
    if (db === this.curDb) return;
    this.curDb = db;
    if (this.isPg) localStorage.setItem(this.lastSchemaKey, db);
    this.filter = '';
    this.filterIn.value = '';
    this.dbSel.title = db;
    if (!this.objs.has(db)) { clear(this.tree, h('div', { class: 'd', style: { padding: '10px' } }, '加载中…')); await this.loadObjs(db); }
    this.drawTree();
    // Queries follow the picked database: switch the session in the background, keep the editor text.
    if (this.sid && !this.dbs.find((d) => d.name === db)?.system) {
      await call('sqlRun', this.sid, this.useStmt(db)).catch((e: any) => toast(`切换到 ${db} 失败：${e.message}`, 'err'));
    }
  }

  /** Statement that switches the session to `db` (MySQL USE / PostgreSQL search_path). */
  private useStmt(db: string) {
    return this.conn.type === 'pg' ? `SET search_path TO ${this.ident(db)};` : `USE ${this.ident(db)};`;
  }

  private async loadObjs(db: string) {
    try {
      this.objs.set(db, await call<ObjNode[]>('sqlObjects', this.sid, db));
    } catch (e: any) {
      toast(e.message, 'err');
      this.objs.set(db, []);
    }
  }


  private drawTree() {
    if (this.treeErr) {
      return clear(this.tree, h('div', { class: 'r', style: { padding: '10px', lineHeight: '1.6', fontSize: '12px' } }, this.treeErr),
        h('div', { class: 'd', style: { padding: '0 10px', fontSize: '12px', lineHeight: '1.6' } }, '可以在右侧直接写 SQL。也可以检查这个账号是否有 SHOW DATABASES / 读取 information_schema 的权限。'));
    }
    const db = this.curDb;
    if (!db) return clear(this.tree, h('div', { class: 'd', style: { padding: '10px' } }, '没有可访问的库'));
    const all = this.objs.get(db);
    if (!all) return clear(this.tree, h('div', { class: 'd', style: { padding: '10px' } }, '加载中…'));
    // The filter box only shows when there is something to filter.
    this.filterIn.hidden = all.length <= 12 && !this.filter;
    const f = this.filter;
    const shown = all.filter((o) => !f || o.name.toLowerCase().includes(f));
    const item = (o: ObjNode) => {
      const canOpen = o.kind === 'table' || o.kind === 'view';
      return h('button', { type: 'button', class: 'li', role: 'option', 'aria-selected': String(this.selTable === o.name), title: o.comment ? `${o.name} · ${o.comment}` : o.name,
        onclick: () => canOpen && this.openTable(db, o.name),
        oncontextmenu: (e: MouseEvent) => (canOpen ? this.tableMenu(e, db, o.name) : e.preventDefault()) },
        ic(KIND_ICON[o.kind] ?? 'table'), h('span', { class: 'k' }, o.name), o.rows !== undefined ? h('span', { class: 'm' }, wan(o.rows)) : null);
    };
    const sec = (label: string, list: ObjNode[]) => (list.length ? [h('div', { class: 'tsec' }, label), ...list.slice(0, 2000).map(item)] : []);
    const tables = shown.filter((o) => o.kind === 'table');
    clear(this.tree,
      ...tables.slice(0, 2000).map(item),
      ...sec('视图', shown.filter((o) => o.kind === 'view')),
      ...sec('函数 / 存储过程', shown.filter((o) => o.kind === 'function' || o.kind === 'procedure')),
      shown.length > 2000 ? h('div', { class: 'd', style: { padding: '6px 10px' } }, `只显示前 2000 个，用上面的筛选缩小范围`) : null,
      !shown.length ? h('div', { class: 'd', style: { padding: '10px' } }, f ? '没有匹配' : '这个库里没有表') : null);
    this.tree.oncontextmenu = (e) => { if (e.target === this.tree) this.dbMenu(e, db); };
  }
  /** Table whose rows the result grid shows (highlighted in the list). */
  private selTable?: string;

  private get writable() {
    return !this.conn.readOnly;
  }

  private dbMenu(e: MouseEvent, db: string) {
    e.preventDefault();
    const sys = this.dbs.find((d) => d.name === db)?.system;
    const w = this.writable && !sys;
    contextMenu(e.clientX, e.clientY, [
      { label: '在编辑器里写 USE', act: () => this.q.set(`${this.useStmt(db)}\n`) },
      '-',
      { label: '＋ 新建表…', disabled: !w, hint: this.conn.readOnly ? '只读' : sys ? '系统库' : undefined, act: () => this.newTable(db) },
      { label: `新建${this.conn.type === 'pg' ? ' schema' : '库'}…`, disabled: !this.writable, act: () => this.createDb() },
      '-',
      { label: '导出库结构 (DDL)', act: () => this.exportDbDdl(db) },
      { label: '刷新', act: async () => { await this.loadObjs(db); this.drawTree(); } },
      { label: '复制库名', act: () => navigator.clipboard.writeText(db) },
      '-',
      { label: `删除${this.conn.type === 'pg' ? ' schema' : '库'}…`, danger: true, disabled: !w, act: () => this.objectOp('dropDb', db) },
    ]);
  }

  private tableMenu(e: MouseEvent, db: string, t: string) {
    e.preventDefault();
    const q = this.ident(db) + '.' + this.ident(t);
    const isView = this.objs.get(db)?.find((o) => o.name === t)?.kind === 'view';
    const w = this.writable && !isView && !this.dbs.find((d) => d.name === db)?.system;
    contextMenu(e.clientX, e.clientY, [
      { label: '打开表', act: () => this.openTable(db, t) },
      { label: '设计表…', disabled: !w, hint: this.conn.readOnly ? '只读' : isView ? '视图' : undefined, act: () => this.designExisting(db, t) },
      { label: '查看结构', act: () => this.openTable(db, t, 'struct') },
      { label: '在编辑器里写 SELECT', act: () => this.q.set(`SELECT * FROM ${q} LIMIT 100;`) },
      '-',
      { label: '＋ 新建表…', disabled: !w, act: () => this.newTable(db) },
      '-',
      { label: '复制表名', act: () => navigator.clipboard.writeText(t) },
      { label: '复制 DDL', act: async () => { navigator.clipboard.writeText(await call<string>('sqlDdl', this.sid, db, t)); toast('已复制 DDL', 'ok'); } },
      '-',
      { label: '清空表…', danger: true, disabled: !w, act: () => this.objectOp('truncate', db, t) },
      { label: '删除表…', danger: true, disabled: !w, act: () => this.objectOp('dropTable', db, t) },
    ]);
  }

  private async newTable(db: string) {
    if (!this.sid) return;
    if (await designTable(this.conn, this.sid, db)) await this.afterDdl(db);
  }

  private async designExisting(db: string, t: string) {
    if (!this.sid) return;
    if (await designTable(this.conn, this.sid, db, t)) {
      this.cols.delete(`${db}.${t}`);
      // The grid for this table shows stale columns; reopen it.
      await this.afterDdl(db);
      if (this.selTable === t) { this.tableView = undefined; this.openTable(db, t); }
    }
  }

  private async afterDdl(db: string) {
    const fresh = await call<DbNode[]>('sqlDatabases', this.sid).catch(() => this.dbs);
    this.dbs = fresh;
    this.drawDbSel();
    await this.loadObjs(db);
    this.drawTree();
  }

  private async createDb() {
    const pg = this.conn.type === 'pg';
    const name = h('input', { class: 'in mono', placeholder: pg ? 'schema 名' : '库名' }) as HTMLInputElement;
    const ok = await modal(pg ? '新建 schema' : '新建库', h('div', null, h('div', { class: 'row' }, h('label', null, '名称'), name),
      pg ? null : h('div', { class: 'd', style: { fontSize: '12px' } }, '字符集 utf8mb4')), [{ label: '取消' }, { label: '创建', kind: 'pri', value: true }], 420);
    if (!ok || !name.value.trim()) return;
    await this.objectOp('createDb', name.value.trim());
  }

  private async objectOp(op: 'dropTable' | 'truncate' | 'createDb' | 'dropDb', db: string, t?: string) {
    if (!this.sid) return;
    // These always go through the confirmation dialog (except createDb), even on test.
    const label = op === 'dropTable' ? `DROP TABLE ${db}.${t}` : op === 'truncate' ? `TRUNCATE TABLE ${db}.${t}` : op === 'dropDb' ? `DROP ${this.conn.type === 'pg' ? 'SCHEMA' : 'DATABASE'} ${db}` : '';
    try {
      const r = await guarded(this.conn.name, label, (confirm) => call<string>('sqlObjectOp', this.sid, op, db, t, confirm));
      if (r === undefined) return;
      toast('已执行', 'ok');
      if (op === 'dropTable' && t && this.selTable === t) { this.selTable = undefined; this.showBelow(null); }
      if (op === 'dropDb') { this.objs.delete(db); if (this.curDb === db) this.curDb = undefined; this.dbs = await call<DbNode[]>('sqlDatabases', this.sid).catch(() => this.dbs); this.drawTree(); }
      else await this.afterDdl(db);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async exportDbDdl(db: string) {
    const tables = (this.objs.get(db) ?? await call<ObjNode[]>('sqlObjects', this.sid, db)).filter((o) => o.kind === 'table');
    const parts: string[] = [];
    for (const t of tables) parts.push((await call<string>('sqlDdl', this.sid, db, t.name).catch((e: any) => `-- ${t.name}: ${e.message}`)) + ';');
    const a = h('a', { href: URL.createObjectURL(new Blob([`-- ${this.conn.name} / ${db}\n-- ${new Date().toLocaleString()}\n\n` + parts.join('\n\n')], { type: 'text/plain;charset=utf-8' })), download: `${db}-schema.sql` }) as HTMLAnchorElement;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    toast(`已导出 ${tables.length} 张表的结构`, 'ok');
  }

  private ident(s: string) {
    return this.conn.type === 'pg' ? `"${s.replace(/"/g, '""')}"` : `\`${s.replace(/`/g, '``')}\``;
  }

  private insertText(text: string) {
    const ta = this.q?.editor;
    if (!ta) return;
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    ta.focus();
  }

  /** Show a table view (or query results) in the lower half; the editor above always stays. */
  private showBelow(el: HTMLElement | null) {
    this.tableView?.dispose();
    this.tableView = undefined;
    clear(this.lower);
    this.lower.appendChild(el ?? this.results);
  }

  private newQuery(initial = '') {
    const isPg = this.conn.type === 'pg';
    const stat = h('span', { class: 'd' });
    let running = false;
    const editor = h('textarea', { class: 'in sq-ed', spellcheck: 'false',
      placeholder: `输入 SQL，Ctrl+Enter 执行（选中部分则只执行选中内容）\n例：SELECT * FROM ${isPg ? 'pg_stat_activity' : 'information_schema.processlist'} LIMIT 100;` }) as HTMLTextAreaElement;
    editor.value = initial;
    const currentSql = () => {
      const { selectionStart: a, selectionEnd: b, value } = editor;
      return (a !== b ? value.slice(a, b) : value).trim();
    };
    const exec = async (sql: string) => {
      if (!this.sid) return toast('未连接', 'err');
      if (running || !sql) return;
      running = true;
      const t0 = Date.now();
      // Results go to the query that started the run, even if the user switches queries meanwhile.
      const results = this.results;
      const qid = this.queries[this.curQ]?.id;
      clear(results, h('div', { class: 'd', style: { padding: '14px' } }, '执行中…'));
      this.showBelow(null);
      this.selTable = undefined;
      this.drawTree();
      this.drawQTabs();
      try {
        const sets = await guarded(this.conn.name, sql, (confirm) => call<ResultSet[]>('sqlRun', this.sid, sql, confirm));
        if (!sets) return void clear(results, h('div', { class: 'd', style: { padding: '14px' } }, '已取消'));
        // One statement: its result as before. Several: Navicat-style tabs 信息 · 结果 1 · 结果 2 …
        // (one tab per statement that returns rows; 信息 lists every statement, rows / affected, time).
        clear(results, sets.length > 1 ? this.renderSets(sets) : sets.map((rs) => this.renderSet(rs)));
        const st = `${sets.length} 条语句 · ${Date.now() - t0}ms`;
        if (this.queries[this.curQ]?.id === qid) stat.textContent = st;
        else { const q = this.queries.find((x) => x.id === qid); if (q) q.stat = st; }
        if (sets.some((s) => !s.columns.length) && /^\s*(CREATE|DROP|ALTER|RENAME)\b/im.test(sql)) this.reload();
      } catch (e: any) {
        clear(results, h('div', { class: 'res bad', style: { margin: '12px' } }, icon(e instanceof ApiError && e.guard?.readOnly ? 'ban' : 'x'), ' ', e.message));
      } finally {
        running = false;
      }
    };
    // Line-number gutter beside the editor (design), kept in step on input and scroll.
    const gut = h('div', { class: 'gut', 'aria-hidden': 'true' });
    const paintGut = () => {
      const n = Math.max(1, editor.value.split('\n').length);
      if (gut.childElementCount !== n) clear(gut, ...Array.from({ length: n }, (_, i) => h('span', null, String(i + 1))));
      gut.scrollTop = editor.scrollTop;
    };
    editor.addEventListener('input', paintGut);
    editor.addEventListener('scroll', () => (gut.scrollTop = editor.scrollTop));
    const explain = () => { const s = currentSql().replace(/;\s*$/, ''); if (s) exec(`EXPLAIN ${s}`); };
    editor.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); exec(currentSql()); }
      if (e.key === 'Tab') { e.preventDefault(); editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end'); paintGut(); }
    };
    // 执行计划 lives in the editor's right-click menu (the design's bar has 格式化 instead).
    editor.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      const sel = editor.selectionStart !== editor.selectionEnd;
      contextMenu(e.clientX, e.clientY, [
        { label: sel ? '执行选中部分' : '执行', hint: 'Ctrl+Enter', act: () => exec(currentSql()) },
        { label: '执行计划（EXPLAIN）', act: explain },
        { label: '格式化', act: () => format() },
        '-',
        { label: '复制', disabled: !sel, act: () => navigator.clipboard.writeText(editor.value.slice(editor.selectionStart, editor.selectionEnd)) },
        { label: '粘贴', act: () => navigator.clipboard.readText().then((t) => { editor.setRangeText(t, editor.selectionStart, editor.selectionEnd, 'end'); paintGut(); }) },
        { label: '全选', act: () => editor.select() },
      ]);
    });
    const format = () => {
      editor.value = formatSql(editor.value);
      paintGut();
      editor.focus();
    };
    const setSql = (sql: string, run = false) => {
      editor.value = sql;
      paintGut();
      editor.focus();
      if (run) exec(sql.trim());
    };
    // Query bar above the editor, the design's buttons (2026-11-30).
    // 执行 becomes 执行选中 while text is selected in the editor (it then runs only the selection).
    const runBtn = barBtn('play', '执行', () => exec(currentSql()), 'pri');
    const syncRun = () => {
      const sel = editor.selectionStart !== editor.selectionEnd && editor.value.slice(editor.selectionStart, editor.selectionEnd).trim() !== '';
      const label = sel ? '执行选中' : '执行';
      // barBtn = <svg icon> + one text node.
      const textNode = [...runBtn.childNodes].find((n) => n.nodeType === Node.TEXT_NODE);
      if (textNode) textNode.textContent = label;
      runBtn.title = sel ? '只执行选中的 SQL（Ctrl+Enter）' : '执行全部（Ctrl+Enter）';
      runBtn.classList.toggle('sel', sel);
    };
    for (const ev of ['select', 'keyup', 'mouseup', 'input', 'focus', 'blur']) editor.addEventListener(ev, syncRun);
    editor.ownerDocument.addEventListener('selectionchange', () => { if (editor.isConnected) syncRun(); });
    const toolbar = h('div', { class: 'sqlbar' },
      runBtn,
      h('span', { class: 'kbd' }, 'Ctrl+Enter'),
      barBtn('braces', '格式化', format, 'ghost'),
      barBtn('cmdlist', '命令库', async () => { const c = await pickCommand(['sql']); if (c) { editor.setRangeText(c, editor.selectionStart, editor.selectionEnd, 'end'); paintGut(); editor.focus(); } }, 'ghost'),
      barBtn('history', '历史', () => this.showHistory(editor), 'ghost'),
      h('span', { class: 'grow' }),
      stat,
      this.conn.readOnly ? h('span', { class: 'hint' }, '只读连接会自动拦截写 SQL') : null);
    toolbar.insertBefore(barBtn('plus', '新增查询', () => this.addQuery(), 'ghost'), toolbar.querySelector('.grow'));
    const top = h('div', { class: 'sq-edbox' }, this.qTabs, toolbar, h('div', { class: 'editor' }, gut, editor));
    const el = h('div', { class: 'sq-sub' });
    // Default: editor one third, results two thirds.
    split(el, top, this.lower, { axis: 'y', key: 'sql.editor2', sized: 'a', def: () => Math.round(el.clientHeight / 3), min: 90, max: () => Math.max(120, el.clientHeight - 80) });
    this.body.appendChild(el);
    this.q = { editor, exec, set: setSql, stat, paint: paintGut };
    this.queries = [{ id: ++this.qSeq, sql: initial, results: this.results, stat: '' }];
    this.curQ = 0;
    this.lower.appendChild(this.results);
    editor.value = initial;
    paintGut();
    this.drawQTabs();
    if (initial && /^SELECT\b/i.test(initial.trim())) exec(initial.trim());
  }

  /** Save the visible editor / lower area into the current query slot. */
  private stashQuery() {
    const cur = this.queries[this.curQ];
    if (!cur) return;
    cur.sql = this.q.editor.value;
    cur.results = this.results;
    cur.tableView = this.tableView;
    cur.selTable = this.selTable;
    cur.stat = this.q.stat.textContent ?? '';
  }

  /** Show query i: its SQL in the editor, its results or table below. Nothing is disposed. */
  private showQuery(i: number) {
    this.curQ = i;
    const t = this.queries[i];
    this.q.editor.value = t.sql;
    this.q.paint();
    this.q.stat.textContent = t.stat;
    this.results = t.results;
    this.tableView = t.tableView;
    this.selTable = t.selTable;
    clear(this.lower);
    this.lower.appendChild(t.tableView?.el ?? t.results);
    this.drawTree();
    this.drawQTabs();
    this.q.editor.focus();
  }

  private switchQuery(i: number) {
    if (i === this.curQ || !this.queries[i]) return;
    this.stashQuery();
    this.showQuery(i);
  }

  /** 新增查询: a fresh, empty query next to the others; the session (and its USE) is shared. */
  private addQuery() {
    this.stashQuery();
    this.queries.push({ id: ++this.qSeq, sql: '', results: h('div', { class: 'results' }), stat: '' });
    this.tableView = undefined;
    this.showQuery(this.queries.length - 1);
  }

  private async closeQuery(i: number) {
    if (this.queries.length <= 1) return;
    if (i === this.curQ) this.stashQuery();
    const t = this.queries[i];
    if (t.tableView && !(await t.tableView.confirmDiscard())) return;
    if (t.sql.trim() && !(await modal('关闭查询？', h('div', null, '编辑器里的 SQL 会丢失（执行过的语句在「历史」里还能找到）。'), [{ label: '取消' }, { label: '关闭', kind: 'dan', value: true }], 400))) return;
    t.tableView?.dispose();
    const wasCur = i === this.curQ;
    this.queries.splice(i, 1);
    if (wasCur) {
      // Show the neighbour that took its place (or the new last one).
      this.tableView = undefined;
      this.showQuery(Math.min(i, this.queries.length - 1));
    } else {
      if (i < this.curQ) this.curQ--;
      this.drawQTabs();
    }
  }

  /** Tab strip above the query bar; hidden while there is a single query (as the design shows). */
  private drawQTabs() {
    this.qTabs.hidden = this.queries.length < 2;
    clear(this.qTabs, ...this.queries.map((t, i) => {
      const name = t.selTable ?? `查询 ${t.id}`;
      return h('button', { type: 'button', role: 'tab', class: 'sq-qt', 'aria-selected': String(i === this.curQ), title: name,
        onclick: () => this.switchQuery(i), onauxclick: (e: MouseEvent) => { if (e.button === 1) this.closeQuery(i); } },
        icon(t.selTable ? 'table' : 'terminal'), h('span', { class: 'nm' }, name),
        h('span', { class: 'x', title: '关闭查询', onclick: (e: Event) => { e.stopPropagation(); this.closeQuery(i); } }, icon('x')));
    }), h('button', { type: 'button', class: 'sq-qt add', title: '新增查询', onclick: () => this.addQuery() }, icon('plus')));
  }

  /** Several statements: tabs 信息 + 结果 N, like Navicat. The first result tab is open. */
  private renderSets(sets: ResultSet[]) {
    const tabs = h('div', { class: 'sq-rtabs', role: 'tablist' });
    const body = h('div', { class: 'sq-rbody' });
    const withRows = sets.map((rs, i) => ({ rs, i })).filter((x) => x.rs.columns.length);
    const info = () => h('div', { class: 'sq-info' },
      h('table', { class: 'dg-off' },
        h('tr', null, h('th', null, '#'), h('th', null, '语句'), h('th', null, '结果'), h('th', null, '耗时')),
        sets.map((rs, i) => {
          const n = withRows.findIndex((x) => x.i === i);
          return h('tr', null, h('td', { class: 'd' }, String(i + 1)), h('td', { class: 'mono' }, rs.sql),
            h('td', null, rs.columns.length ? h('span', { class: 'link', onclick: () => pick(n + 1) }, `结果 ${n + 1} · ${rs.rows.length} 行${rs.truncated ? '（已截断）' : ''}`) : h('span', { class: 'g' }, `影响 ${rs.affected ?? 0} 行`)),
            h('td', { class: 'd' }, `${rs.ms} ms`));
        })));
    const labels = ['信息', ...withRows.map((_x, k) => `结果 ${k + 1}`)];
    const pick = (k: number) => {
      [...tabs.children].forEach((t, j) => { t.classList.toggle('on', j === k); t.setAttribute('aria-selected', String(j === k)); });
      clear(body, k === 0 ? info() : this.renderSet(withRows[k - 1].rs));
    };
    labels.forEach((l, k) => tabs.appendChild(h('button', { type: 'button', role: 'tab', class: 'sq-rt', title: k ? withRows[k - 1].rs.sql : '每条语句的执行情况', onclick: () => pick(k) },
      l)));
    pick(withRows.length ? 1 : 0);
    return h('div', { class: 'sq-multi' }, tabs, body);
  }

  private renderSet(rs: ResultSet) {
    if (!rs.columns.length) {
      return h('div', { class: 'rs' }, h('div', { class: 'rh' }, h('span', { class: 'g' }, icon('check'), ` 影响 ${rs.affected ?? 0} 行`), h('span', null, `${rs.ms}ms`), h('span', { class: 'mono' }, rs.sql.slice(0, 120))));
    }
    return h('div', { class: 'rs' },
      h('div', { class: 'rh' },
        h('span', null, h('b', { class: 'pg' }, String(rs.rows.length)), ` 行${rs.truncated ? '（已截断，仅显示前 2000 行）' : ''}`),
        h('span', { class: 'pg' }, `${rs.ms} ms`),
        h('span', { class: 'mono', style: { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: '1' } }, rs.sql),
        barBtn('download', '导出 CSV', () => downloadCsv(this.conn.name, rs.columns, rs.rows))),
      h('table', null,
        h('tr', null, h('th', { style: { width: '44px' } }, '#'), rs.columns.map((c) => h('th', null, c))),
        rs.rows.map((r, i) => h('tr', null, h('td', { class: 'd' }, i + 1), r.map((v) => (v === null ? h('td', { class: 'null' }, 'NULL') : h('td', { title: String(v) }, String(v))))))));
  }

  private async showHistory(editor: HTMLTextAreaElement) {
    const items = await call<any[]>('history', this.conn.id);
    let close: (() => void) | undefined;
    const list = h('div', { style: { maxHeight: '60vh', overflow: 'auto' } },
      items.length ? items.map((it) => h('div', { class: 'cmd-card', style: { cursor: 'pointer' }, onclick: () => { editor.value = it.text; close?.(); editor.focus(); } },
        h('div', { class: 't' }, h('span', { class: 'd', style: { fontSize: '11.5px' } }, fmtTime(it.at)), it.blocked && h('span', { class: 'chip ro' }, '已拦截')),
        h('code', null, it.text))) : h('div', { class: 'd' }, '暂无历史'));
    const p = modal('SQL 历史 · ' + this.conn.name, list, [{ label: '关闭' }], 720);
    close = () => (list.ownerDocument.querySelector('.mask .dlg-head .x') as HTMLElement)?.click();
    await p;
  }

  // ---------- table tab ----------
  /**
   * Design (2026-11-30): clicking a table puts `select * … limit` in the editor and shows the table's
   * rows under it, paged and editable (the result grid of the design). The grid is the existing
   * TableView, so 结构 / 索引 / DDL / 筛选 / 提交修改 still work.
   */
  private async openTable(db: string, table: string, view: 'data' | 'struct' = 'data') {
    if (this.tableView && !(await this.tableView.confirmDiscard())) return;
    const q = `${this.ident(db)}.${this.ident(table)}`;
    this.q.set(`select *\n  from ${q}\n limit 50;`);
    this.selTable = table;
    this.drawTree();
    const tv = new TableView(this, db, table, view);
    this.showBelow(tv.el);
    this.tableView = tv;
    this.drawQTabs();
  }

  /** Used by TableView. */
  get session() { return this.sid; }
  quote(s: string) { return this.ident(s); }
  afterWrite(db: string) { this.loadObjs(db).then(() => this.drawTree()); }
}

type Edits = Map<number, Map<string, unknown>>;

class TableView {
  readonly el = h('div', { class: 'sq-tv' });
  dispose() { this.el.remove(); }
  private filt: HTMLElement;
  private grid = h('div', { class: 'sq-grid' });
  private foot = h('div', { class: 'sq-foot' });
  private alt = h('div', { class: 'sq-alt' });
  private cols: ColInfo[] = [];
  private page?: Page;
  private pageNo = 1;
  private size = 200;
  private where = '';
  private order = '';
  private edits: Edits = new Map();
  private added: Record<string, unknown>[] = [];
  private deleted = new Set<number>();
  private view: 'data' | 'struct' | 'index' | 'ddl';
  private obj?: ObjNode;

  constructor(private tab: SqlTab, private db: string, private table: string, view: 'data' | 'struct') {
    this.view = view;
    const w = h('input', { class: 'in mono', placeholder: "例：status = 'OFFLINE' AND area LIKE 'A%'", onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') apply(); } }) as HTMLInputElement;
    const o = h('input', { class: 'in mono', placeholder: '例：last_seen DESC', style: { width: '200px', flex: 'none' }, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') apply(); } }) as HTMLInputElement;
    const apply = async () => {
      if (!(await this.confirmDiscard())) return;
      this.where = w.value.trim(); this.order = o.value.trim(); this.pageNo = 1; this.load();
    };
    this.filt = h('div', { class: 'sq-filt' }, h('span', { class: 'd' }, 'WHERE'), w, h('span', { class: 'd' }, '排序'), o, h('button', { class: 'btn sm pri', onclick: apply }, '应用'),
      h('button', { class: 'btn sm', onclick: () => { w.value = ''; o.value = ''; apply(); } }, '清除'));
    // Design (2026-11-30): the result bar (rows · ms · hint · pager · CSV · commit) sits right above
    // the grid. The WHERE filter and 结构 / 索引 / DDL are one click away in the bar (筛选 / 查看).
    this.filt.hidden = true;
    this.el.append(this.foot, this.filt, this.grid, this.alt);
    // Only one of grid / alt is visible; otherwise both flex and split the height.
    this.alt.style.display = 'none';
    this.size = 50;
    this.init();
  }

  private get sid() { return this.tab.session; }
  private get conn() { return this.tab.conn; }
  private get dirty() { return this.edits.size + this.added.length + this.deleted.size; }

  private async init() {
    try {
      const [cols, objs] = await Promise.all([call<ColInfo[]>('sqlColumns', this.sid, this.db, this.table), call<ObjNode[]>('sqlObjects', this.sid, this.db)]);
      this.cols = cols;
      this.obj = objs.find((x) => x.name === this.table);
    } catch (e: any) {
      clear(this.grid, h('div', { class: 'r', style: { padding: '12px' } }, e.message));
      return;
    }
    this.drawHead();
    if (this.view === 'data') this.load(); else this.switchView(this.view);
  }

  /** The design has no table header strip; 结构 / 索引 / DDL / 筛选 open from the result bar's 查看 menu. */
  private drawHead() {
    if (this.view !== 'data' && this.page === undefined) this.drawAltBar();
  }
  private viewMenu(anchor: HTMLElement) {
    const r = anchor.getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, [
      { label: '数据', act: () => this.switchView('data') },
      { label: '结构', act: () => this.switchView('struct') },
      { label: '索引', act: () => this.switchView('index') },
      { label: 'DDL', act: () => this.switchView('ddl') },
      '-',
      { label: this.filt.hidden ? 'WHERE / 排序筛选…' : '收起筛选', act: () => { this.filt.hidden = !this.filt.hidden; if (!this.filt.hidden) (this.filt.querySelector('input') as HTMLInputElement).focus(); } },
    ]);
  }
  /** Bar shown above 结构 / 索引 / DDL: what it is and the way back to the data. */
  private drawAltBar() {
    const label = { data: '数据', struct: '结构', index: '索引', ddl: 'DDL' }[this.view];
    clear(this.foot, h('span', null, h('b', { class: 'pg' }, `${this.db}.${this.table}`), ` · ${label}`),
      h('span', { class: 'r' }, barBtn('table', '回到数据', () => this.switchView('data')), barBtn('eye', '查看', () => this.viewMenu(this.foot.querySelector('.r .btn:last-child') as HTMLElement), 'ghost')));
  }

  private async switchView(v: typeof this.view) {
    if (v !== 'data' && !(await this.confirmDiscard())) return;
    this.view = v;
    const data = v === 'data';
    this.filt.style.display = data ? '' : 'none';
    this.grid.style.display = data ? '' : 'none';
    this.alt.style.display = data ? 'none' : '';
    if (data) return this.load();
    this.drawAltBar();
    clear(this.alt, h('div', { class: 'd', style: { padding: '12px' } }, '加载中…'));
    try {
      if (v === 'struct') {
        // Column widths: the grid fits each column to its text, but 主键 is an icon (no text) and 可空
        // is one character, so they came out at the minimum and the 默认值 text ran under them
        // (2026-12-02 screenshot). Give every column a width that fits its header and content.
        const W = [44, 0, 0, 64, 0, 64, 0, 0];
        clear(this.alt, h('table', { class: 'sq-struct', 'data-grid-key': 'sql:struct' },
          h('tr', null, ...['#', '列名', '类型', '可空', '默认值', '主键', '其他', '注释'].map((x, i) => h('th', W[i] ? { 'data-max': String(W[i]), style: { width: `${W[i]}px` } } : null, x))),
          ...this.cols.map((c, i) => h('tr', null, h('td', { class: 'd' }, String(i + 1)), h('td', { class: 'mono' }, c.name), h('td', { class: 'mono' }, c.type), h('td', null, c.nullable ? '是' : '否'),
            h('td', { class: c.default === null ? 'null' : 'mono' }, c.default ?? 'NULL'), h('td', { class: 'sq-pkc', title: c.key ? '主键' : undefined }, c.key ? h('span', { class: 'pk' }, icon('key'), ' 是') : ''), h('td', { class: 'd' }, c.extra), h('td', null, c.comment)))));
      } else if (v === 'index') {
        const idx = await call<IdxInfo[]>('sqlIndexes', this.sid, this.db, this.table);
        clear(this.alt, h('table', null, h('tr', null, ...['索引名', '列', '唯一', '类型'].map((x) => h('th', null, x))),
          ...idx.map((x) => h('tr', null, h('td', { class: 'mono' }, x.name + (x.primary ? '（主键）' : '')), h('td', { class: 'mono' }, x.columns.join(', ')), h('td', null, x.unique ? '是' : ''), h('td', { class: 'd' }, x.type))),
          !idx.length ? h('tr', null, h('td', { class: 'd', colspan: '4' }, '没有索引')) : null));
      } else {
        const ddl = await call<string>('sqlDdl', this.sid, this.db, this.table);
        clear(this.alt, h('div', { class: 'sq-ddlbar' }, h('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(ddl); toast('已复制', 'ok'); } }, '复制'),
          this.conn.type === 'pg' ? h('span', { class: 'd', style: { fontSize: '12px' } }, 'PostgreSQL 没有 SHOW CREATE TABLE，这是根据表结构生成的，外键和触发器不包含在内') : null),
          h('pre', { class: 'sq-ddl mono' }, ddl));
      }
    } catch (e: any) {
      clear(this.alt, h('div', { class: 'r', style: { padding: '12px' } }, e.message));
    }
  }

  private async load() {
    clear(this.foot, h('span', { class: 'd' }, '读取中…'));
    try {
      this.page = await call<Page>('sqlTableData', this.sid, this.db, this.table, { where: this.where, order: this.order, page: this.pageNo, size: this.size });
      this.edits.clear(); this.added = []; this.deleted.clear();
      this.drawGrid();
    } catch (e: any) {
      clear(this.grid, h('div', { class: 'r', style: { padding: '12px' } }, e.message));
      clear(this.foot);
    }
  }

  private pkIdx() {
    return this.cols.map((c, i) => (c.key ? i : -1)).filter((i) => i >= 0);
  }
  /** Only tables with a primary key, on a writable connection, can be edited in the grid. */
  private get editable() {
    return !this.conn.readOnly && this.obj?.kind !== 'view' && this.pkIdx().length > 0 && (this.page?.columns ?? []).length === this.cols.length;
  }

  private drawGrid() {
    const p = this.page!;
    const typeOf = new Map(this.cols.map((c) => [c.name, c]));
    const editable = this.editable;
    const rows = p.rows.map((r, i) => {
      const ed = this.edits.get(i);
      const del = this.deleted.has(i);
      return h('tr', { class: `${ed ? 'ed' : ''} ${del ? 'del' : ''}`, oncontextmenu: (e: MouseEvent) => this.rowMenu(e, i) },
        h('td', { class: 'd' }, String((p.page - 1) * p.size + i + 1)),
        ...r.map((v, ci) => {
          const col = p.columns[ci];
          const changed = ed?.has(col);
          const val = changed ? ed!.get(col) : v;
          const td = h('td', { class: `${val === null ? 'null' : ''} ${changed ? 'ch' : ''}`, title: val === null ? 'NULL' : String(val).length > 40 ? String(val) : undefined }, val === null ? 'NULL' : String(val).length > 200 ? String(val).slice(0, 200) + '…' : String(val));
          if (editable && !del && !typeOf.get(col)?.key) td.ondblclick = () => this.editCell(td, i, col, val);
          return td;
        }));
    });
    const addRows = this.added.map((vals, ai) => h('tr', { class: 'add' }, h('td', { class: 'g' }, icon('plus')),
      ...p.columns.map((col) => {
        const has = col in vals;
        const td = h('td', { class: `${has ? 'ch' : 'd'}` }, has ? (vals[col] === null ? 'NULL' : String(vals[col])) : typeOf.get(col)?.default != null ? `默认 ${typeOf.get(col)!.default}` : typeOf.get(col)?.extra.includes('auto_increment') || typeOf.get(col)?.extra === 'identity' ? '自动' : '');
        td.ondblclick = () => this.editNew(td, ai, col);
        return td;
      })));
    // Column widths are remembered per connection + table.
    clear(this.grid, h('table', { 'data-grid-key': `sql:${this.conn.id}:${this.db}.${this.table}` },
      h('tr', null, h('th', { 'data-col': '#', 'data-max': '70' }, '#'), ...p.columns.map((c) => {
        const ci = typeOf.get(c);
        return h('th', { 'data-col': c, title: ci ? `${ci.type}${ci.comment ? ' · ' + ci.comment : ''}` : undefined, onclick: () => this.sortBy(c) },
          ci?.key ? h('span', { class: 'pk', title: '主键' }, icon('key')) : null, c, ci ? h('small', null, ci.type.replace(/\(.*\)/, '')) : null,
          this.order.replace(/\s+/g, ' ').toLowerCase() === `${this.tab.quote(c)} desc`.toLowerCase() ? ' ↓' : this.order.toLowerCase() === this.tab.quote(c).toLowerCase() ? ' ↑' : '');
      })),
      ...rows, ...addRows,
      !p.rows.length && !this.added.length ? h('tr', null, h('td', { class: 'd', colspan: String(p.columns.length + 1) }, '没有数据')) : null));
    this.drawFoot();
  }

  private sortBy(c: string) {
    const q = this.tab.quote(c);
    this.order = this.order === q ? `${q} DESC` : q;
    (this.filt.querySelectorAll('input')[1] as HTMLInputElement).value = this.order;
    this.confirmDiscard().then((ok) => { if (ok) { this.pageNo = 1; this.load(); } });
  }

  private drawFoot() {
    const p = this.page!;
    const pages = p.total !== undefined ? Math.max(1, Math.ceil(p.total / p.size)) : undefined;
    const go = async (n: number) => { if (!(await this.confirmDiscard())) return; this.pageNo = n; this.load(); };
    const n = this.dirty;
    const sizeSel = h('select', { class: 'in', 'aria-label': '每页行数', style: { width: '86px', height: '26px' }, onchange: async (e: any) => { if (!(await this.confirmDiscard())) { e.target.value = String(this.size); return; } this.size = Number(e.target.value); this.pageNo = 1; this.load(); } },
      ...[20, 50, 100, 200, 500].map((s) => h('option', { value: String(s), selected: s === this.size || undefined }, `${s} 行/页`))) as HTMLSelectElement;
    const hint = n ? h('span', { class: 'tag t-ro' }, `${n} 处修改未提交`)
      : !this.editable ? h('span', { class: 'd' }, this.conn.readOnly ? '只读连接' : this.obj?.kind === 'view' ? '视图不能编辑' : this.pkIdx().length ? '' : '没有主键，不能直接编辑')
      : h('span', { class: 'd' }, '双击单元格可修改');
    const total = p.total !== undefined ? p.total : p.rows.length;
    const viewBtn = barBtn('eye', '查看', () => this.viewMenu(viewBtn), 'ghost');
    viewBtn.title = '结构 / 索引 / DDL / WHERE 筛选';
    // Result bar as designed: 行数 · 耗时 · 提示 ... 翻页 / 每页 / 导出 CSV / 撤销 / 提交.
    clear(this.foot,
      h('span', null, h('b', { class: 'pg' }, total.toLocaleString()), ' 行 · ', h('span', { class: 'pg' }, `${p.ms} ms`)),
      hint,
      h('span', { class: 'r' },
        viewBtn,
        this.editable && !n ? barBtn('plus', '新增行', () => { this.added.push({}); this.drawGrid(); this.grid.scrollTop = this.grid.scrollHeight; }, 'ghost') : null,
        h('button', { class: 'btn sm', title: '上一页', 'aria-label': '上一页', disabled: p.page <= 1 || undefined, onclick: () => go(p.page - 1) }, icon('chev-l')),
        h('span', { class: 'pg' }, `${p.page}${pages ? ' / ' + pages : ''}`),
        h('button', { class: 'btn sm', title: '下一页', 'aria-label': '下一页', disabled: (pages ? p.page >= pages : p.rows.length < p.size) || undefined, onclick: () => go(p.page + 1) }, icon('chev')),
        sizeSel,
        barBtn('download', '导出 CSV', () => this.exportCsv()),
        n ? barBtn('x', '撤销修改', () => { this.edits.clear(); this.added = []; this.deleted.clear(); this.drawGrid(); }, 'ghost keep') : null,
        n ? barBtn('check', '提交修改…', () => this.commit(), 'pri') : null));
  }

  private editCell(td: HTMLElement, row: number, col: string, cur: unknown) {
    const ci = this.cols.find((c) => c.name === col);
    const inp = h('textarea', { class: 'sq-cell mono', rows: '1' }) as HTMLTextAreaElement;
    inp.value = cur === null ? '' : String(cur);
    const nullBox = ci?.nullable ? h('label', { class: 'sq-null' }, h('input', { type: 'checkbox', checked: cur === null || undefined }), 'NULL') : null;
    const done = (save: boolean) => {
      if (save) {
        const isNull = !!(nullBox?.querySelector('input') as HTMLInputElement | null)?.checked;
        const v = isNull ? null : inp.value;
        const orig = this.page!.rows[row][this.page!.columns.indexOf(col)];
        const m = this.edits.get(row) ?? new Map();
        if (v === orig || (v !== null && orig !== null && String(orig) === v)) m.delete(col); else m.set(col, v);
        if (m.size) this.edits.set(row, m); else this.edits.delete(row);
      }
      this.drawGrid();
    };
    inp.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); done(true); }
      if (e.key === 'Escape') done(false);
    };
    inp.onblur = () => setTimeout(() => { if (!td.contains(document.activeElement)) done(true); }, 0);
    clear(td, inp, nullBox);
    td.classList.add('editing');
    inp.focus();
    inp.select();
  }

  private editNew(td: HTMLElement, ai: number, col: string) {
    const inp = h('input', { class: 'sq-cell mono' }) as HTMLInputElement;
    inp.value = col in this.added[ai] ? String(this.added[ai][col] ?? '') : '';
    const done = (save: boolean) => {
      if (save) { if (inp.value === '') delete this.added[ai][col]; else this.added[ai][col] = inp.value; }
      this.drawGrid();
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') done(true); if (e.key === 'Escape') done(false); };
    inp.onblur = () => done(true);
    clear(td, inp);
    inp.focus();
  }

  private rowMenu(e: MouseEvent, i: number) {
    e.preventDefault();
    const p = this.page!;
    contextMenu(e.clientX, e.clientY, [
      { label: '复制这一行（制表符分隔）', act: () => navigator.clipboard.writeText(p.rows[i].map((v) => (v === null ? '' : String(v))).join('\t')) },
      { label: '复制为 INSERT 语句', act: () => navigator.clipboard.writeText(`INSERT INTO ${this.tab.quote(this.db)}.${this.tab.quote(this.table)} (${p.columns.map((c) => this.tab.quote(c)).join(', ')}) VALUES (${p.rows[i].map((v) => (v === null ? 'NULL' : `'${String(v).replace(/'/g, "''")}'`)).join(', ')});`) },
      '-',
      this.editable ? { label: this.deleted.has(i) ? '取消删除标记' : '标记删除这一行', danger: !this.deleted.has(i), act: () => { this.deleted.has(i) ? this.deleted.delete(i) : this.deleted.add(i); this.edits.delete(i); this.drawGrid(); } }
        : { label: '标记删除（需要主键且非只读）', disabled: true, act: () => undefined },
    ]);
  }

  private pkOf(i: number) {
    const p = this.page!;
    const pk: Record<string, unknown> = {};
    for (const c of this.cols.filter((x) => x.key)) pk[c.name] = p.rows[i][p.columns.indexOf(c.name)];
    return pk;
  }

  private async commit() {
    const edits = [...this.edits.entries()].map(([i, m]) => ({ pk: this.pkOf(i), set: Object.fromEntries(m) }));
    const inserts = this.added.filter((x) => Object.keys(x).length);
    const deletes = [...this.deleted].map((i) => this.pkOf(i));
    let preview: string[];
    try {
      preview = await call<string[]>('sqlPlanEdits', this.sid, this.db, this.table, edits, inserts, deletes);
    } catch (e: any) {
      return toast(e.message, 'err');
    }
    if (!preview.length) return toast('没有要提交的修改', 'info');
    // The tab may be popped out (its tab bar entry isn't .on then): ask the connection's env.
    const prodTag = S.envOf(this.conn)?.kind === 'prod' ? '（生产）' : '';
    const ok = await modal(`提交修改 · ${this.conn.name}${prodTag}`, h('div', null,
      h('div', { class: 'd', style: { fontSize: '12px', marginBottom: '6px' } }, `将在一个事务里执行 ${preview.length} 条语句，只按主键定位行；任何一条影响多于 1 行都会整体回滚：`),
      h('pre', { class: 'cmd-preview mono sq-prev' }, preview.join(';\n') + ';')), [{ label: '取消' }, { label: '确认提交', kind: deletes.length || prodTag ? 'dan' : 'pri', value: true }], 640);
    if (!ok) return;
    try {
      const r = await guarded(this.conn.name, preview.join(';\n'), (confirm) => call<number[]>('sqlApplyEdits', this.sid, this.db, this.table, edits, inserts, deletes, confirm));
      if (r === undefined) return;
      toast(`已提交 ${r.length} 条，影响 ${r.reduce((a, b) => a + b, 0)} 行`, 'ok');
      this.load();
      if (inserts.length || deletes.length) this.tab.afterWrite(this.db);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  async confirmDiscard() {
    if (!this.dirty) return true;
    return !!(await modal('放弃未提交的修改？', h('div', null, `${this.table} 有 ${this.dirty} 处修改还没提交。`), [{ label: '返回' }, { label: '放弃修改', kind: 'dan', value: true }], 420));
  }

  private exportCsv() {
    if (!this.page) return toast('先切到「数据」读取数据', 'info');
    downloadCsv(`${this.conn.name}-${this.table}`, this.page.columns, this.page.rows);
    if (this.page.total !== undefined && this.page.total > this.page.rows.length) toast(`只导出了当前页 ${this.page.rows.length} 行；全表请用 SQL 或调大每页行数`, 'info');
  }
}
