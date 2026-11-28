import { h, clear, call, toast, guarded, uiDoc } from './util';
import { Conn } from './state';

interface ColSpec { name: string; type: string; length?: string; notNull: boolean; pk: boolean; autoInc: boolean; default?: string; comment?: string; origName?: string }
interface IdxSpec { name: string; columns: string[]; unique: boolean }
interface TableSpec { name: string; comment?: string; engine?: string; charset?: string; collation?: string; columns: ColSpec[]; indexes: IdxSpec[] }

const MY_COLLATIONS: Record<string, string[]> = {
  utf8mb4: ['utf8mb4_general_ci', 'utf8mb4_unicode_ci', 'utf8mb4_0900_ai_ci', 'utf8mb4_bin'],
  utf8: ['utf8_general_ci', 'utf8_unicode_ci', 'utf8_bin'],
  latin1: ['latin1_swedish_ci', 'latin1_bin'],
  gbk: ['gbk_chinese_ci', 'gbk_bin'],
};
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x));

/**
 * Navicat-style table designer for create and alter. Returns true when DDL ran.
 * The preview is for the user; the main process rebuilds the SQL from the spec.
 */
export async function designTable(conn: Conn, sid: string, db: string, existing?: string): Promise<boolean> {
  const isPg = conn.type === 'pg';
  const types = await call<string[]>('sqlTypes', sid);
  let before: TableSpec | undefined;
  let spec: TableSpec;
  if (existing) {
    before = await call<TableSpec>('sqlTableSpec', sid, db, existing);
    spec = clone(before);
  } else {
    spec = {
      name: '', comment: '', engine: isPg ? undefined : 'InnoDB', charset: isPg ? undefined : 'utf8mb4', collation: isPg ? undefined : 'utf8mb4_general_ci',
      columns: [{ name: 'id', type: 'BIGINT', notNull: true, pk: true, autoInc: true, comment: '主键' }],
      indexes: [],
    };
  }
  let sel = 0;
  let tab: 'cols' | 'idx' | 'sql' = 'cols';

  return new Promise((resolve) => {
    const mask = h('div', { class: 'mask' });
    const d = uiDoc();
    const close = (v: boolean) => { mask.remove(); d.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !d.querySelector('.mask .danger-box')) close(false); };
    const body = h('div', { class: 'td-body' });
    const prev = h('pre', { class: 'td-prev mono' });
    const status = h('span', { style: { fontSize: '12px' } });
    const tabsEl = h('div', { class: 'td-tabs' });
    let timer: ReturnType<typeof setTimeout> | undefined;

    const refreshPreview = () => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(async () => {
        try {
          const p = await call<{ sql: string[]; drops: string[] }>('sqlPlanTable', sid, db, spec, before);
          prev.textContent = p.sql.length ? p.sql.join(';\n\n') + ';' : '-- 没有改动';
          clear(status, p.drops.length ? h('span', { class: 'r' }, `⚠ 将删除字段 ${p.drops.join('、')}，数据会丢失`) : h('span', { class: 'g' }, `✓ 字段名不重复${spec.columns.some((c) => c.pk) ? ' · 主键已设置' : ''}`),
            !spec.columns.some((c) => c.pk) ? h('span', { class: 'y' }, ' · 没有主键，以后不能在表格里直接编辑这张表') : null);
          prev.classList.remove('r');
        } catch (e: any) {
          prev.textContent = `-- ${e.message}`;
          prev.classList.add('r');
          clear(status, h('span', { class: 'r' }, `✗ ${e.message}`));
        }
      }, 150);
    };

    const inp = (val: string, on: (v: string) => void, attrs: Record<string, any> = {}) =>
      h('input', { class: 'in', value: val, oninput: (e: any) => { on(e.target.value); refreshPreview(); }, ...attrs }) as HTMLInputElement;
    const chk = (val: boolean, on: (v: boolean) => void, disabled = false) =>
      h('input', { type: 'checkbox', checked: val || undefined, disabled: disabled || undefined, onchange: (e: any) => { on(e.target.checked); draw(); refreshPreview(); } });

    const markSel = () => body.querySelectorAll('.td-cols tbody tr').forEach((r, i) => r.classList.toggle('sel', i === sel));
    const drawCols = () => {
      const rows = spec.columns.map((c, i) => h('tr', { class: i === sel ? 'sel' : '', onclick: () => { if (sel !== i) { sel = i; markSel(); } } },
        h('td', { class: 'd' }, String(i + 1)),
        h('td', null, inp(c.name, (v) => { const old = c.name; c.name = v; for (const ix of spec.indexes) ix.columns = ix.columns.map((x) => (x === old ? v : x)); }, { class: 'in mono', placeholder: '字段名' })),
        h('td', null, h('select', { class: 'in', onchange: (e: any) => { c.type = e.target.value; refreshPreview(); } },
          ...(types.includes(c.type) ? types : [c.type, ...types]).map((t) => h('option', { value: t, selected: t === c.type || undefined }, t)))),
        h('td', null, inp(c.length ?? '', (v) => (c.length = v), { class: 'in mono', placeholder: /ENUM|SET/.test(c.type) ? "'a','b'" : '' })),
        h('td', { class: 'c' }, chk(c.notNull || c.pk, (v) => (c.notNull = v), c.pk)),
        h('td', { class: 'c' }, chk(c.pk, (v) => { c.pk = v; if (v) c.notNull = true; if (!v) c.autoInc = false; })),
        h('td', { class: 'c' }, chk(c.autoInc, (v) => { c.autoInc = v; if (v && !isPg) { c.pk = true; c.notNull = true; } })),
        h('td', null, inp(c.default ?? '', (v) => (c.default = v || undefined), { class: 'in mono', placeholder: c.autoInc ? '自动' : '', disabled: c.autoInc || undefined })),
        h('td', null, inp(c.comment ?? '', (v) => (c.comment = v), { placeholder: '注释' }))));
      const move = (d: number) => {
        const j = sel + d;
        if (j < 0 || j >= spec.columns.length) return;
        [spec.columns[sel], spec.columns[j]] = [spec.columns[j], spec.columns[sel]];
        sel = j; draw(); refreshPreview();
      };
      const add = (at: number, c: ColSpec) => { spec.columns.splice(at, 0, c); sel = at; draw(); refreshPreview(); (body.querySelectorAll('.td-cols tbody tr')[sel]?.querySelector('input') as HTMLInputElement | null)?.focus(); };
      const blank = (): ColSpec => ({ name: '', type: 'VARCHAR', length: '64', notNull: false, pk: false, autoInc: false });
      const has = (n: string) => spec.columns.some((c) => c.name.toLowerCase() === n);
      clear(body,
        h('div', { class: 'td-scroll' }, h('table', { class: 'td-cols' },
          h('thead', null, h('tr', null, ...['', '字段名', '类型', '长度', '非空', '主键', '自增', '默认值', '注释'].map((x) => h('th', null, x)))),
          h('tbody', null, ...rows))),
        h('div', { class: 'td-tool' },
          h('button', { class: 'btn', onclick: () => add(spec.columns.length, blank()) }, '＋ 添加字段'),
          h('button', { class: 'btn', onclick: () => add(sel, blank()) }, '插入字段'),
          h('button', { class: 'btn', onclick: () => move(-1) }, '↑ 上移'),
          h('button', { class: 'btn', onclick: () => move(1) }, '↓ 下移'),
          h('button', { class: 'btn dan', onclick: () => { if (spec.columns.length <= 1) return toast('至少保留一个字段', 'err'); const n = spec.columns[sel].name; spec.columns.splice(sel, 1); spec.indexes.forEach((i) => (i.columns = i.columns.filter((x) => x !== n))); sel = Math.min(sel, spec.columns.length - 1); draw(); refreshPreview(); } }, '删除字段'),
          isPg ? h('span', { class: 'd', style: { fontSize: '11.5px' } }, 'PostgreSQL 不能调整已有字段的顺序') : null,
          h('span', { class: 'd', style: { marginLeft: 'auto', fontSize: '12px' } }, '常用：'),
          h('button', { class: 'btn', disabled: has('id') || undefined, onclick: () => { spec.columns.forEach((c) => (c.pk = false)); add(0, { name: 'id', type: 'BIGINT', notNull: true, pk: true, autoInc: true, comment: '主键' }); } }, '＋ id 主键'),
          h('button', { class: 'btn', disabled: (has('created_at') && has('updated_at')) || undefined, onclick: () => {
            const ts = isPg ? 'TIMESTAMP' : 'DATETIME';
            if (!has('created_at')) spec.columns.push({ name: 'created_at', type: ts, notNull: true, pk: false, autoInc: false, default: 'CURRENT_TIMESTAMP', comment: '创建时间' });
            // MySQL can keep updated_at current itself; PG needs a trigger, so just default it.
            if (!has('updated_at')) spec.columns.push({ name: 'updated_at', type: ts, notNull: true, pk: false, autoInc: false, default: 'CURRENT_TIMESTAMP', comment: '更新时间' });
            sel = spec.columns.length - 1; draw(); refreshPreview();
          } }, '＋ created_at / updated_at')));
    };

    const drawIdx = () => {
      const names = spec.columns.map((c) => c.name).filter(Boolean);
      clear(body,
        h('div', { class: 'td-scroll' }, h('table', { class: 'td-cols' },
          h('thead', null, h('tr', null, ...['索引名', '字段（按顺序勾选）', '唯一', ''].map((x) => h('th', null, x)))),
          h('tbody', null, ...spec.indexes.map((ix, i) => h('tr', null,
            h('td', { style: { width: '220px' } }, inp(ix.name, (v) => (ix.name = v), { class: 'in mono' })),
            h('td', null, h('div', { class: 'td-idxcols' }, ...names.map((n) => {
              const on = ix.columns.includes(n);
              return h('span', { class: `td-chip ${on ? 'on' : ''}`, onclick: () => { ix.columns = on ? ix.columns.filter((x) => x !== n) : [...ix.columns, n]; draw(); refreshPreview(); } }, on ? `${ix.columns.indexOf(n) + 1}. ${n}` : n);
            }))),
            h('td', { class: 'c', style: { width: '60px' } }, chk(ix.unique, (v) => (ix.unique = v))),
            h('td', { style: { width: '40px' } }, h('span', { class: 'kf-mini', onclick: () => { spec.indexes.splice(i, 1); draw(); refreshPreview(); } }, '✕')))),
            !spec.indexes.length ? h('tr', null, h('td', { class: 'd', colspan: '4' }, '没有索引（主键在「字段」页设置）')) : null))),
        h('div', { class: 'td-tool' }, h('button', { class: 'btn', onclick: () => { const c = spec.columns[sel]?.name || names[0] || 'col'; spec.indexes.push({ name: `idx_${c}`, columns: names.length ? [c] : [], unique: false }); draw(); refreshPreview(); } }, '＋ 添加索引')));
    };

    const drawSql = () => clear(body, h('pre', { class: 'td-prev mono', style: { flex: '1', margin: '0' } }, prev.textContent ?? ''));

    const draw = () => {
      clear(tabsEl, ...([['cols', `字段 (${spec.columns.length})`], ['idx', `索引 (${spec.indexes.length})`], ['sql', 'SQL 预览']] as const).map(([k, l]) =>
        h('span', { class: tab === k ? 'on' : '', onclick: () => { tab = k; draw(); } }, l)));
      if (tab === 'cols') drawCols(); else if (tab === 'idx') drawIdx(); else drawSql();
    };

    const charsetSel = isPg ? null : h('select', { class: 'in', style: { width: '110px' }, onchange: (e: any) => { spec.charset = e.target.value; spec.collation = MY_COLLATIONS[spec.charset!]?.[0]; drawMeta(); refreshPreview(); } },
      ...Object.keys(MY_COLLATIONS).map((c) => h('option', { value: c, selected: c === spec.charset || undefined }, c))) as HTMLSelectElement | null;
    const meta = h('div', { class: 'td-meta' });
    const drawMeta = () => clear(meta,
      h('span', { class: 'd' }, '表名'), inp(spec.name, (v) => (spec.name = v.trim()), { class: 'in mono', style: { width: '220px' }, placeholder: 't_xxx' }),
      h('span', { class: 'd' }, '注释'), inp(spec.comment ?? '', (v) => (spec.comment = v), { style: { width: '240px' } }),
      isPg ? null : [
        h('span', { class: 'd', style: { marginLeft: 'auto' } }, '引擎'),
        h('select', { class: 'in', style: { width: '100px' }, onchange: (e: any) => { spec.engine = e.target.value; refreshPreview(); } }, ...['InnoDB', 'MyISAM', 'MEMORY'].map((x) => h('option', { value: x, selected: x === spec.engine || undefined }, x))),
        h('span', { class: 'd' }, '字符集'), charsetSel,
        h('select', { class: 'in', style: { width: '170px' }, onchange: (e: any) => { spec.collation = e.target.value; refreshPreview(); } },
          ...(MY_COLLATIONS[spec.charset ?? 'utf8mb4'] ?? [spec.collation ?? '']).map((x) => h('option', { value: x, selected: x === spec.collation || undefined }, x))),
      ]);
    drawMeta();
    if (before && !isPg) {
      // Charset/engine changes on an existing table rewrite all rows; keep them read-only here.
      meta.querySelectorAll('select').forEach((s) => ((s as HTMLSelectElement).disabled = true));
    }

    const apply = async () => {
      try {
        const r = await guarded(conn.name, prev.textContent ?? '', (confirm) => call<{ sql: string[] }>('sqlApplyTable', sid, db, spec, before, confirm));
        if (r === undefined) return;
        if (!r.sql.length) { toast('没有改动', 'info'); return; }
        toast(before ? `已修改表 ${spec.name}` : `已创建表 ${spec.name}`, 'ok');
        close(true);
      } catch (e: any) {
        toast(e.message, 'err');
      }
    };

    const dlg = h('div', { class: 'dlg td-dlg' },
      h('div', { class: 'dlg-head' }, h('b', null, `${before ? '设计表' : '新建表'} · ${db}${before ? '.' + before.name : ''}`),
        h('span', { class: 'd', style: { fontSize: '12px', marginLeft: '10px' } }, conn.name), h('span', { class: 'x', onclick: () => close(false) }, '✕')),
      meta, tabsEl, body,
      h('div', { class: 'td-prevbox' }, h('div', { class: 'd', style: { fontSize: '11.5px', marginBottom: '4px' } }, 'SQL 预览（实时生成）'), prev),
      h('div', { class: 'dlg-foot' }, status, h('span', { style: { flex: '1' } }),
        h('button', { class: 'btn', onclick: () => close(false) }, '取消'),
        h('button', { class: 'btn', onclick: () => { navigator.clipboard.writeText(prev.textContent ?? ''); toast('已复制', 'ok'); } }, '复制 SQL'),
        h('button', { class: 'btn pri', onclick: apply }, before ? '保存修改' : '创建表')));
    mask.appendChild(dlg);
    d.body.appendChild(d.adoptNode(mask));
    d.addEventListener('keydown', onKey);
    draw();
    refreshPreview();
    if (!existing) (meta.querySelector('input') as HTMLInputElement)?.focus();
  });
}
