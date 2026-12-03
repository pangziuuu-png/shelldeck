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

/** One inner tab: either a SQL query editor or a table view. */
interface Sub { id: string; title: string; icon: IconName; el: HTMLElement; focus?: () => void; dispose?: () => void; confirmClose?: () => Promise<boolean> }

export class SqlTab {
  el: HTMLElement;
  private sid?: string;
  private tree = h('div', { class: 'sq-tree' });
  private treeBox: HTMLElement;
  private bar = h('div', { class: 'sq-tabs' });
  private body = h('div', { class: 'sq-body' });
  private status = h('span', { class: 'cb-srv' }, '连接中…');
  private dbs: DbNode[] = [];
  private objs = new Map<string, ObjNode[]>();
  private cols = new Map<string, ColInfo[]>();
  private open = new Set<string>();
  private showSys = false;
  private filter = '';
  private kinds = new Set<string>(['table', 'view', 'function', 'procedure']);
  private subs: Sub[] = [];
  private cur?: string;
  private queryN = 0;
  private treeErr?: string;
  onTitle?: (s: 'ok' | 'off' | 'warn') => void;

  constructor(readonly conn: Conn) {
    const filter = h('input', { class: 'in', placeholder: '搜索表、视图、列…', oninput: (e: any) => { this.filter = e.target.value.trim().toLowerCase(); this.drawTree(); } });
    const kindBtn = (k: string, label: string) => h('span', { class: `sq-k on`, onclick: (e: any) => { this.kinds.has(k) ? this.kinds.delete(k) : this.kinds.add(k); e.target.classList.toggle('on'); this.drawTree(); } }, label);
    this.treeBox = h('div', { class: 'sq-left' },
      h('div', { class: 'sq-lt' }, filter),
      h('div', { class: 'sq-kinds' }, kindBtn('table', '表'), kindBtn('view', '视图'), kindBtn('function', '函数'), kindBtn('procedure', '过程'),
        h('label', { class: 'sq-sys' }, h('input', { type: 'checkbox', onchange: (e: any) => { this.showSys = e.target.checked; this.drawTree(); } }), '系统库')),
      this.tree);
    const right = h('div', { class: 'sq-right' }, this.bar, this.body);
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
    this.subs.find((s) => s.id === this.cur)?.focus?.();
  }

  dispose() {
    for (const s of this.subs) s.dispose?.();
    if (this.sid) call('closeSession', this.sid);
  }

  private async connect() {
    try {
      const r = await call<{ sid: string; info: string; hops: string[] }>('openSession', this.conn.id);
      this.sid = r.sid;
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
    try {
      this.dbs = await call<DbNode[]>('sqlDatabases', this.sid);
    } catch (e: any) {
      this.dbs = [];
      this.treeErr = e.message;
    }
    if (!this.open.size) {
      const want = this.conn.database || (this.conn.type === 'pg' ? 'public' : undefined);
      const first = this.dbs.find((d) => d.name === want) ?? this.dbs.filter((d) => !d.system).length === 1 ? this.dbs.find((d) => !d.system) : undefined;
      if (first) this.open.add(`db:${first.name}`);
    }
    for (const k of this.open) if (k.startsWith('db:')) await this.loadObjs(k.slice(3));
    this.drawTree();
  }

  private async loadObjs(db: string) {
    try {
      this.objs.set(db, await call<ObjNode[]>('sqlObjects', this.sid, db));
    } catch (e: any) {
      toast(e.message, 'err');
      this.objs.set(db, []);
    }
  }

  private async toggle(key: string, load?: () => Promise<void>) {
    if (this.open.has(key)) this.open.delete(key);
    else { this.open.add(key); if (load) await load(); }
    this.drawTree();
  }

  private drawTree() {
    if (this.treeErr) {
      return clear(this.tree, h('div', { class: 'r', style: { padding: '10px', lineHeight: '1.6', fontSize: '12px' } }, this.treeErr),
        h('div', { class: 'd', style: { padding: '0 10px', fontSize: '12px', lineHeight: '1.6' } }, '可以在右侧直接写 SQL。也可以检查这个账号是否有 SHOW DATABASES / 读取 information_schema 的权限。'));
    }
    const f = this.filter;
    const rows: (HTMLElement | null)[] = [];
    const dbs = this.dbs.filter((d) => this.showSys || !d.system);
    for (const db of dbs) {
      const dk = `db:${db.name}`;
      const objs = (this.objs.get(db.name) ?? []).filter((o) => this.kinds.has(o.kind));
      const hit = (o: ObjNode) => !f || o.name.toLowerCase().includes(f) || (this.cols.get(`${db.name}.${o.name}`) ?? []).some((c) => c.name.toLowerCase().includes(f));
      const shown = objs.filter(hit);
      if (f && this.objs.has(db.name) && !shown.length && !db.name.toLowerCase().includes(f)) continue;
      const isOpen = this.open.has(dk) || (!!f && shown.length > 0);
      rows.push(h('div', { class: `n ${db.system ? 'd' : ''}`, onclick: () => this.toggle(dk, () => this.loadObjs(db.name)), oncontextmenu: (e: MouseEvent) => this.dbMenu(e, db.name) },
        twisty(isOpen), ic('db'), h('span', { class: 'nm' }, db.name),
        h('small', null, db.system ? '系统' : `${db.tables} 张表${db.size ? ' · ' + fmtBytes(db.size) : ''}`)));
      if (!isOpen) continue;
      if (!this.objs.has(db.name)) { rows.push(h('div', { class: 'n l1 d' }, '加载中…')); continue; }
      const groups: [string, string, ObjNode[]][] = [
        ['table', '表', shown.filter((o) => o.kind === 'table')],
        ['view', '视图', shown.filter((o) => o.kind === 'view')],
        ['fn', '函数 / 存储过程', shown.filter((o) => o.kind === 'function' || o.kind === 'procedure')],
      ];
      for (const [gk, label, list] of groups) {
        if (!list.length) continue;
        const key = `g:${db.name}:${gk}`;
        const gOpen = !this.open.has(`closed:${key}`);
        rows.push(h('div', { class: 'n l1', onclick: () => { this.open.has(`closed:${key}`) ? this.open.delete(`closed:${key}`) : this.open.add(`closed:${key}`); this.drawTree(); } },
          twisty(gOpen), h('span', { class: 'nm' }, label), h('small', null, String(list.length))));
        if (!gOpen) continue;
        for (const o of list.slice(0, 2000)) {
          const tk = `t:${db.name}.${o.name}`;
          const tOpen = this.open.has(tk);
          const canOpen = o.kind === 'table' || o.kind === 'view';
          rows.push(h('div', { class: `n l2 ${this.cur === tk ? 'sel' : ''}`, title: o.comment ? `${o.name} · ${o.comment}` : o.name,
            onclick: () => canOpen && this.toggle(tk, async () => { if (!this.cols.has(`${db.name}.${o.name}`)) this.cols.set(`${db.name}.${o.name}`, await call<ColInfo[]>('sqlColumns', this.sid, db.name, o.name).catch(() => [])); }),
            ondblclick: () => canOpen && this.openTable(db.name, o.name),
            oncontextmenu: (e: MouseEvent) => canOpen && this.tableMenu(e, db.name, o.name) },
          twisty(canOpen ? tOpen : undefined), ic(KIND_ICON[o.kind] ?? 'table'), h('span', { class: 'nm' }, o.name),
          o.rows !== undefined ? h('small', null, wan(o.rows)) : null));
          if (tOpen) for (const c of this.cols.get(`${db.name}.${o.name}`) ?? []) {
            rows.push(h('div', { class: 'n l3 d', title: c.comment || undefined, ondblclick: () => this.insertText(c.name) },
              c.key ? h('span', { class: 'pk', title: '主键' }, icon('key')) : twisty(), h('span', { class: 'nm' }, `${c.name}`), h('small', null, c.type)));
          }
        }
        if (list.length > 2000) rows.push(h('div', { class: 'n l2 d' }, `… 还有 ${list.length - 2000} 个，用搜索缩小范围`));
      }
      if (!shown.length) rows.push(h('div', { class: 'n l1 d' }, f ? '没有匹配' : '没有表'));
    }
    if (!dbs.length) rows.push(h('div', { class: 'd', style: { padding: '10px' } }, this.dbs.length ? '只有系统库，勾选上方「系统库」显示' : '没有可访问的库'));
    clear(this.tree, ...rows);
  }

  private get writable() {
    return !this.conn.readOnly;
  }

  private dbMenu(e: MouseEvent, db: string) {
    e.preventDefault();
    const sys = this.dbs.find((d) => d.name === db)?.system;
    const w = this.writable && !sys;
    contextMenu(e.clientX, e.clientY, [
      { label: '新建查询（使用这个库）', act: () => this.newQuery(this.conn.type === 'pg' ? `SET search_path TO ${this.ident(db)};\n` : `USE ${this.ident(db)};\n`) },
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
      { label: '在新查询中 SELECT', act: () => this.newQuery(`SELECT * FROM ${q} LIMIT 100;`) },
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
      // An open tab for this table shows stale columns; close and reopen it.
      const id = `t:${db}.${t}`;
      const open = this.subs.find((s) => s.id === id);
      await this.afterDdl(db);
      if (open) { open.dispose?.(); open.el.remove(); this.subs.splice(this.subs.indexOf(open), 1); this.openTable(db, t); }
    }
  }

  private async afterDdl(db: string) {
    const fresh = await call<DbNode[]>('sqlDatabases', this.sid).catch(() => this.dbs);
    this.dbs = fresh;
    this.open.add(`db:${db}`);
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
      if (op === 'dropTable' && t) {
        const s = this.subs.find((x) => x.id === `t:${db}.${t}`);
        if (s) { s.el.remove(); this.subs.splice(this.subs.indexOf(s), 1); if (!this.subs.length) this.newQuery(); else this.show(this.subs[0].id); }
      }
      if (op === 'dropDb') { this.open.delete(`db:${db}`); this.objs.delete(db); this.dbs = await call<DbNode[]>('sqlDatabases', this.sid).catch(() => this.dbs); this.drawTree(); }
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
    const s = this.subs.find((x) => x.id === this.cur);
    const ta = s?.el.querySelector('textarea') as HTMLTextAreaElement | null;
    if (!ta) return;
    ta.setRangeText(text, ta.selectionStart, ta.selectionEnd, 'end');
    ta.focus();
  }

  // ---------- inner tabs ----------
  private add(s: Sub) {
    this.subs.push(s);
    this.body.appendChild(s.el);
    this.show(s.id);
  }

  private show(id: string) {
    this.cur = id;
    for (const s of this.subs) s.el.style.display = s.id === id ? '' : 'none';
    this.drawBar();
    this.subs.find((s) => s.id === id)?.focus?.();
    if (id.startsWith('t:')) this.drawTree();
  }

  private async closeSub(id: string) {
    const i = this.subs.findIndex((s) => s.id === id);
    if (i < 0) return;
    const s = this.subs[i];
    if (s.confirmClose && !(await s.confirmClose())) return;
    s.dispose?.();
    s.el.remove();
    this.subs.splice(i, 1);
    if (!this.subs.length) this.newQuery();
    else if (this.cur === id) this.show(this.subs[Math.min(i, this.subs.length - 1)].id);
    else this.drawBar();
  }

  private drawBar() {
    clear(this.bar, ...this.subs.map((s) => h('span', { class: `sq-t ${s.id === this.cur ? 'on' : ''}`, title: s.title, onclick: () => this.show(s.id),
      onauxclick: (e: MouseEvent) => { if (e.button === 1) this.closeSub(s.id); } },
    ic(s.icon), h('span', { class: 'nm' }, s.title), h('span', { class: 'x', title: '关闭', onclick: (e: Event) => { e.stopPropagation(); this.closeSub(s.id); } }, icon('x')))),
    h('span', { class: 'sq-t add', onclick: () => this.newQuery() }, icon('plus'), '新查询'));
  }

  private newQuery(initial = '') {
    const n = ++this.queryN;
    const id = `q:${n}`;
    const isPg = this.conn.type === 'pg';
    const results = h('div', { class: 'results' });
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
      clear(results, h('div', { class: 'd', style: { padding: '14px' } }, '执行中…'));
      try {
        const sets = await guarded(this.conn.name, sql, (confirm) => call<ResultSet[]>('sqlRun', this.sid, sql, confirm));
        if (!sets) return void clear(results, h('div', { class: 'd', style: { padding: '14px' } }, '已取消'));
        clear(results, sets.map((rs) => this.renderSet(rs)));
        stat.textContent = `${sets.length} 条语句 · ${Date.now() - t0}ms`;
        if (sets.some((s) => !s.columns.length) && /^\s*(CREATE|DROP|ALTER|RENAME)\b/im.test(sql)) this.reload();
      } catch (e: any) {
        clear(results, h('div', { class: 'res bad', style: { margin: '12px' } }, icon(e instanceof ApiError && e.guard?.readOnly ? 'ban' : 'x'), ' ', e.message));
      } finally {
        running = false;
      }
    };
    editor.onkeydown = (e: KeyboardEvent) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); exec(currentSql()); }
      if (e.key === 'Tab') { e.preventDefault(); editor.setRangeText('  ', editor.selectionStart, editor.selectionEnd, 'end'); }
    };
    // Query bar above the editor (2026-11-30 redesign).
    const toolbar = h('div', { class: 'sqlbar' },
      barBtn('play', '执行', () => exec(currentSql()), 'pri'),
      h('span', { class: 'kbd' }, 'Ctrl+Enter'),
      barBtn('radar', '执行计划', () => { const s = currentSql().replace(/;\s*$/, ''); if (s) exec(`EXPLAIN ${s}`); }, 'ghost'),
      barBtn('cmdlist', '命令库', async () => { const c = await pickCommand(['sql']); if (c) { editor.setRangeText(c, editor.selectionStart, editor.selectionEnd, 'end'); editor.focus(); } }, 'ghost'),
      barBtn('history', '历史', () => this.showHistory(editor), 'ghost'),
      h('span', { class: 'grow' }),
      stat,
      this.conn.readOnly ? h('span', { class: 'hint' }, '只读连接会自动拦截写 SQL') : null);
    const top = h('div', { class: 'sq-edbox' }, toolbar, editor);
    const el = h('div', { class: 'sq-sub' });
    // Default: editor one third, results two thirds.
    split(el, top, results, { axis: 'y', key: 'sql.editor2', sized: 'a', def: () => Math.round(el.clientHeight / 3), min: 90, max: () => Math.max(120, el.clientHeight - 80) });
    this.add({ id, title: `查询 ${n}`, icon: 'terminal', el, focus: () => editor.focus(),
      confirmClose: async () => !editor.value.trim() || !!(await modal('关闭查询？', h('div', null, '编辑器里的 SQL 会丢失（历史记录里还能找到执行过的语句）。'), [{ label: '取消' }, { label: '关闭', kind: 'dan', value: true }], 400)) });
    if (initial && /^SELECT\b/i.test(initial.trim())) exec(initial.trim());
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
  private openTable(db: string, table: string, view: 'data' | 'struct' = 'data') {
    const id = `t:${db}.${table}`;
    if (this.subs.find((s) => s.id === id)) return this.show(id);
    new TableView(this, db, table, view);
  }

  /** Used by TableView. */
  addSub(s: Sub) { this.add(s); }
  get session() { return this.sid; }
  quote(s: string) { return this.ident(s); }
  afterWrite(db: string) { this.loadObjs(db).then(() => this.drawTree()); }
}

type Edits = Map<number, Map<string, unknown>>;

class TableView {
  private el = h('div', { class: 'sq-sub sq-tv' });
  private head = h('div', { class: 'sq-th' });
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
    this.filt = h('div', { class: 'sq-filt' }, h('span', { class: 'd' }, 'WHERE'), w, h('span', { class: 'd' }, '排序'), o, h('button', { class: 'btn pri', onclick: apply }, '应用'),
      h('button', { class: 'btn', onclick: () => { w.value = ''; o.value = ''; apply(); } }, '清除'));
    this.el.append(this.head, this.filt, this.grid, this.foot, this.alt);
    // Only one of grid / alt is visible; otherwise both flex and split the height.
    this.alt.style.display = 'none';
    tab.addSub({ id: `t:${db}.${table}`, title: table, icon: 'table', el: this.el, confirmClose: () => this.confirmDiscard() });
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

  private drawHead() {
    const btn = (v: typeof this.view, label: string) => h('button', { class: `btn ${this.view === v ? 'on' : ''}`, onclick: () => this.switchView(v) }, label);
    const pk = this.cols.filter((c) => c.key).map((c) => c.name);
    clear(this.head, h('span', { class: 'nm mono' }, `${this.db}.${this.table}`),
      h('span', { class: 'd', style: { fontSize: '12px' } }, [this.obj?.kind === 'view' ? '视图' : '', this.obj?.rows !== undefined ? `约 ${wan(this.obj.rows)} 行` : '', this.obj?.size ? fmtBytes(this.obj.size) : '', pk.length ? `主键 ${pk.join(', ')}` : '无主键（只读）'].filter(Boolean).join(' · ')),
      h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '6px' } }, btn('data', '数据'), btn('struct', '结构'), btn('index', '索引'), btn('ddl', 'DDL'),
        barBtn('download', '导出', () => this.exportCsv())));
  }

  private async switchView(v: typeof this.view) {
    if (v !== 'data' && !(await this.confirmDiscard())) return;
    this.view = v;
    this.drawHead();
    const data = v === 'data';
    this.filt.style.display = data ? '' : 'none';
    this.grid.style.display = data ? '' : 'none';
    this.foot.style.display = data ? '' : 'none';
    this.alt.style.display = data ? 'none' : '';
    if (data) return this.load();
    clear(this.alt, h('div', { class: 'd', style: { padding: '12px' } }, '加载中…'));
    try {
      if (v === 'struct') {
        clear(this.alt, h('table', null, h('tr', null, ...['#', '列名', '类型', '可空', '默认值', '主键', '其他', '注释'].map((x) => h('th', null, x))),
          ...this.cols.map((c, i) => h('tr', null, h('td', { class: 'd' }, String(i + 1)), h('td', { class: 'mono' }, c.name), h('td', { class: 'mono' }, c.type), h('td', null, c.nullable ? '是' : '否'),
            h('td', { class: c.default === null ? 'null' : 'mono' }, c.default ?? 'NULL'), h('td', { class: 'pk' }, c.key ? icon('key') : ''), h('td', { class: 'd' }, c.extra), h('td', null, c.comment)))));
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
    const sizeSel = h('select', { class: 'in', style: { width: '90px' }, onchange: async (e: any) => { if (!(await this.confirmDiscard())) { e.target.value = String(this.size); return; } this.size = Number(e.target.value); this.pageNo = 1; this.load(); } },
      ...[50, 200, 500, 1000].map((s) => h('option', { value: String(s), selected: s === this.size || undefined }, `${s} 行/页`))) as HTMLSelectElement;
    clear(this.foot,
      h('button', { class: 'btn sm', title: '上一页', 'aria-label': '上一页', disabled: p.page <= 1 || undefined, onclick: () => go(p.page - 1) }, icon('chev-l')),
      h('span', { class: 'pg' }, `${p.page}${pages ? ' / ' + pages : ''}`),
      h('button', { class: 'btn sm', title: '下一页', 'aria-label': '下一页', disabled: (pages ? p.page >= pages : p.rows.length < p.size) || undefined, onclick: () => go(p.page + 1) }, icon('chev')),
      sizeSel,
      h('span', { class: 'd' }, `${p.total !== undefined ? `共 ${p.total.toLocaleString()} 行` : '行数统计超时'} · ${p.ms}ms`),
      n ? h('span', { class: 'tag t-ro' }, `${n} 处修改未提交`) : !this.editable ? h('span', { class: 'd' }, this.conn.readOnly ? '只读连接' : this.obj?.kind === 'view' ? '视图不能编辑' : this.pkIdx().length ? '' : '没有主键，不能直接编辑') : h('span', { class: 'd' }, '双击单元格修改'),
      h('span', { style: { marginLeft: 'auto', display: 'flex', gap: '6px' } },
        this.editable ? barBtn('plus', '新增行', () => { this.added.push({}); this.drawGrid(); this.grid.scrollTop = this.grid.scrollHeight; }) : null,
        n ? barBtn('x', '撤销修改', () => { this.edits.clear(); this.added = []; this.deleted.clear(); this.drawGrid(); }, 'ghost') : null,
        n ? barBtn('check', '提交修改…', () => this.commit(), 'pri') : null,
        barIcon('refresh', '重新加载', async () => { if (await this.confirmDiscard()) this.load(); })));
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

  private async confirmDiscard() {
    if (!this.dirty) return true;
    return !!(await modal('放弃未提交的修改？', h('div', null, `${this.table} 有 ${this.dirty} 处修改还没提交。`), [{ label: '返回' }, { label: '放弃修改', kind: 'dan', value: true }], 420));
  }

  private exportCsv() {
    if (!this.page) return toast('先切到「数据」读取数据', 'info');
    downloadCsv(`${this.conn.name}-${this.table}`, this.page.columns, this.page.rows);
    if (this.page.total !== undefined && this.page.total > this.page.rows.length) toast(`只导出了当前页 ${this.page.rows.length} 行；全表请用 SQL 或调大每页行数`, 'info');
  }
}
