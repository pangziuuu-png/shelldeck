import { h, clear, toast } from './util';
import { paintJson } from './codeEditor';
import { copy, copyBtn, area, seg, kv, head, acceptDrop, fileDrop, sd } from './toolKit';
import {
  ENCODINGS, decodeBytes, guessEncoding, toHex, parseHex, type Enc, type Repair,
  xmlToJson, jsonToXml, XmlError, XML_DEFAULTS, type XmlOpts,
  parseCsv, guessType, csvToSql, COL_LABEL, type ColType, type Dialect,
  runRegex, regexCompatNotes, REGEX_SNIPPETS,
} from '../main/tools2';
import { coversHost, type ParseResult, type CertSummary } from '../main/certhost';
import { cronTool } from './cronTool';
import { mdTool } from './mdTool';

/** Toolbox batch 2 (design/v29-tools2.html): 编码转换, JSON⇄XML, CSV→SQL, 正则测试, 证书解析. */
export type Tool2Id = 'gbk' | 'xml' | 'csv' | 'regex' | 'cert' | 'cron' | 'md';

const fileBtn = (label: string, onClick: () => void) => h('button', { class: 'btn', onclick: onClick }, label);
const b64 = (b: Uint8Array) => { let s = ''; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
const unb64 = (s: string) => { const t = atob(s.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')); return Uint8Array.from(t, (c) => c.charCodeAt(0)); };

async function readPicked(title: string, exts: string[], maxMb = 20): Promise<{ name: string; path: string; bytes: Uint8Array } | null> {
  const p = await sd().tools.pickFile(title, exts);
  return p ? readPath(p, maxMb) : null;
}
async function readPath(p: string, maxMb = 20) {
  try { return await sd().tools.readFile(p, maxMb); } catch (e: any) { toast(String(e.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); return null; }
}

// =============================================================== GBK / 编码转换
function gbkTool(): HTMLElement {
  let mode = 'fix' as 'fix' | 'enc' | 'dec';
  let enc: Enc = 'gbk';
  let fmt: 'hex' | 'b64' = 'hex';
  const input = area('', 4);
  const out = h('div');
  const note = h('div');
  let file: { name: string; bytes: Uint8Array } | null = null;
  const fileInfo = h('div');
  let seq = 0;

  const placeholder = () => {
    input.placeholder = mode === 'fix' ? '粘贴乱码，比如 鏁版嵁搴撹繛鎺ュけ璐…' : mode === 'enc' ? '输入文字，转成指定编码的字节' : '粘贴十六进制（e4 bd a0 / 0xE4,0xBD / \\xe4\\xbd）或 Base64';
  };
  const repairTable = (rs: Repair[]) => h('div', { class: 'tl-tbl' },
    h('div', { class: 'tl-tr tl-th', style: { gridTemplateColumns: 'minmax(220px,.5fr) 1fr auto' } }, h('span', null, '推测的原因'), h('span', null, '还原后的文字'), h('span')),
    rs.map((r, i) => {
      const good = r.score >= 0.75;
      return h('div', { class: `tl-tr ${i === 0 && good ? 'best' : ''}`, style: { gridTemplateColumns: 'minmax(220px,.5fr) 1fr auto' } },
        h('span', { class: i === 0 && good ? '' : 'd' }, r.why, i === 0 && good && h('span', { class: 'tl-tag ok' }, '最可能')),
        h('span', { class: `mono ${good ? '' : 'd'}`, style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, good ? r.text.slice(0, 2000) : `（不像正常文字）${r.text.slice(0, 60)}`),
        copyBtn(() => r.text));
    }));

  const run = async () => {
    const my = ++seq;
    clear(out); clear(note);
    const v = input.value;
    if (!v.trim()) return;
    if (mode === 'fix') {
      const rs: Repair[] = await sd().tools.repair(v);
      if (my !== seq) return;
      const useful = rs.filter((r) => r.enc !== 'as-is' || rs[0] === r);
      if (rs[0].enc === 'as-is') note.append(h('div', { class: 'tl-st ok' }, '✓ 这段看起来就是正常文字，不需要还原'));
      if (rs[0].enc !== 'as-is') out.append(repairTable(useful.slice(0, 5)));
      return;
    }
    if (mode === 'enc') {
      const bytes: Uint8Array = await sd().tools.encode(v, enc);
      if (my !== seq) return;
      const s = fmt === 'hex' ? toHex(bytes) : b64(bytes);
      const back = decodeBytes(bytes, enc);
      out.append(h('div', { class: 'tl-outwrap' }, h('pre', { class: 'tl-code tl-mini', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, s), copyBtn(() => s)));
      note.append(h('div', { class: `tl-st ${back === v ? 'd' : 'y'}` }, `${bytes.length} 字节`, back !== v && ` · ⚠ 有字符 ${ENCODINGS.find((e) => e.id === enc)!.label} 里没有，变成了 ?`));
      return;
    }
    let bytes: Uint8Array | null = parseHex(v);
    if (!bytes) { try { bytes = unb64(v); } catch { bytes = null; } }
    if (!bytes?.length) { note.append(h('div', { class: 'tl-st bad' }, '✕ 不是十六进制也不是 Base64')); return; }
    out.append(h('div', { class: 'tl-tbl' }, ENCODINGS.map((e) => {
      let t: string, ok = true;
      try { t = decodeBytes(bytes!, e.id, true); } catch { t = decodeBytes(bytes!, e.id); ok = false; }
      return h('div', { class: 'tl-tr', style: { gridTemplateColumns: '90px 1fr auto' } }, h('span', { class: 'd' }, e.label),
        h('span', { class: `mono ${ok ? '' : 'd'}`, style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, ok ? t.slice(0, 2000) : `（有无效字节）${t.slice(0, 80)}`), copyBtn(() => t));
    })));
    note.append(h('div', { class: 'tl-st d' }, `${bytes.length} 字节`));
  };

  // Whole-file conversion: detect, show a preview, save as UTF-8 (original untouched).
  const loadFile = async (f: { name: string; bytes: Uint8Array } | null) => {
    if (!f) return;
    file = f;
    const g = guessEncoding(f.bytes);
    let cur: Enc = g.enc;
    const preview = h('pre', { class: 'tl-code tl-mini', style: { whiteSpace: 'pre-wrap', maxHeight: '220px' } });
    const paint = () => {
      const text = cur === g.enc ? g.text : decodeBytes(f.bytes, cur);
      preview.textContent = text.slice(0, 3000) + (text.length > 3000 ? '\n…' : '');
      return text;
    };
    paint();
    const encSel = h('select', { class: 'in', style: { width: 'auto' }, onchange: (e: Event) => { cur = (e.target as HTMLSelectElement).value as Enc; paint(); } },
      ENCODINGS.map((e) => h('option', { value: e.id, selected: e.id === cur }, e.label))) as HTMLSelectElement;
    const save = async (bom: boolean) => {
      const text = cur === g.enc ? g.text.replace(/^﻿/, '') : decodeBytes(f.bytes, cur);
      const name = f.name.replace(/(\.[^.]+)?$/, (m) => `.utf8${m || '.txt'}`);
      const p = await sd().tools.saveText(name, text, 'utf-8', bom);
      if (p) toast(`已保存到 ${p}`, 'ok');
    };
    clear(fileInfo, h('div', { class: 'tl-filebox' },
      h('div', { class: 'tl-bar' }, h('b', null, f.name), h('span', { class: 'd' }, `${(f.bytes.length / 1024).toFixed(1)} KB · 识别为 `), encSel,
        h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => save(true), title: 'Excel 打开 UTF-8 CSV 需要 BOM 才不乱码' }, '另存为 UTF-8（带 BOM，给 Excel）'),
        h('button', { class: 'btn pri', onclick: () => save(false) }, '另存为 UTF-8'),
        h('span', { class: 'tl-cp', onclick: () => { file = null; clear(fileInfo); } }, '关闭')),
      preview));
  };

  input.addEventListener('input', run);
  fileDrop(input, async (p) => loadFile(await readPath(p)));
  const encBar = h('span', { class: 'tl-bar' });
  const paintBar = () => clear(encBar, mode === 'enc' && [
    h('span', { class: 'd' }, '编码'), seg<Enc>(ENCODINGS.map((e) => [e.id, e.label]), () => enc, (v) => { enc = v; run(); }),
    seg<'hex' | 'b64'>([['hex', '十六进制'], ['b64', 'Base64']], () => fmt, (v) => { fmt = v; run(); })]);
  const lab = h('div', { class: 'tl-lab' });
  const setMode = (v: typeof mode) => {
    mode = v; placeholder(); paintBar();
    lab.textContent = v === 'fix' ? '贴进乱码，或拖进 .log / .csv / .txt 文件' : v === 'enc' ? '文字' : '字节（十六进制 / Base64）';
    run();
  };
  setMode('fix');
  return h('div', { class: 'tl-tool' },
    head('GBK / 编码转换', 'UTF-8 · GBK / GB18030 · Big5 · Latin-1 · UTF-16'),
    h('div', { class: 'tl-bar' }, seg<typeof mode>([['fix', '乱码还原'], ['enc', '文字 → 字节'], ['dec', '字节 → 文字']], () => mode, setMode),
      fileBtn('拖入文件 / 选择文件', async () => loadFile(await readPicked('选择要转换编码的文件', ['txt', 'log', 'csv', 'sql', 'properties', 'xml', 'json', 'ini', 'conf']))),
      encBar),
    fileInfo, lab, input, note, out,
    h('div', { class: 'tl-info' }, '拖进文件时，可以把整个文件转成 UTF-8 另存一份，原文件不动。适合 Windows 上导出的 GBK 格式 CSV，或者在服务器上显示乱码的日志。'));
}

// =============================================================== JSON ⇄ XML
function paintXml(pre: HTMLElement, src: string) {
  // Light highlighting: tags, attribute names, attribute values. Text stays plain.
  const re = /(<\/?)([\w.:-]+)|([\w.:-]+)(=)("[^"]*"|'[^']*')|(\/?>)|(<!--[\s\S]*?-->|<\?[\s\S]*?\?>)/g;
  let last = 0, m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    if (m.index > last) pre.append(src.slice(last, m.index));
    if (m[2]) pre.append(h('span', { class: 'xt' }, m[1] + m[2]));
    else if (m[3]) pre.append(h('span', { class: 'xa' }, m[3]), m[4], h('span', { class: 'xv' }, m[5]));
    else if (m[6]) pre.append(h('span', { class: 'xt' }, m[6]));
    else pre.append(h('span', { class: 'd' }, m[7]));
    last = re.lastIndex;
  }
  pre.append(src.slice(last));
}

function xmlTool(): HTMLElement {
  let dir: 'x2j' | 'j2x' = 'x2j';
  const o: XmlOpts = { ...XML_DEFAULTS };
  const input = area('', 18);
  const outBox = h('div', { class: 'tl-out' });
  const status = h('span', { class: 'tl-st' });
  let last = '';
  const run = () => {
    clear(outBox); last = '';
    status.textContent = '';
    if (!input.value.trim()) return;
    try {
      last = dir === 'x2j' ? xmlToJson(input.value, o) : jsonToXml(input.value, o);
      const pre = h('pre', { class: 'tl-code' });
      if (last.length > 300_000) pre.textContent = last;
      else if (dir === 'x2j') last.split('\n').forEach((l, i, a) => { paintJson(pre, l); if (i < a.length - 1) pre.append('\n'); });
      else paintXml(pre, last);
      outBox.append(pre);
      status.className = 'tl-st ok'; status.textContent = '✓ 已转换';
    } catch (e: any) {
      status.className = 'tl-st bad';
      status.textContent = e instanceof XmlError && dir === 'x2j' ? `✕ 第 ${e.line} 行第 ${e.col} 列：${e.message}` : `✕ ${e.message}`;
    }
  };
  input.addEventListener('input', run);
  acceptDrop(input, run);
  const ph = () => { input.placeholder = dir === 'x2j' ? '粘贴 XML（SOAP 报文、老系统接口返回…），或拖进文件' : '粘贴 JSON，或拖进文件'; };
  ph();
  const opts = h('span', { class: 'tl-bar' });
  const ck = (label: string, get: () => boolean, set: (v: boolean) => void, title = '') =>
    h('label', { class: 'tl-ck', title }, h('input', { type: 'checkbox', checked: get(), onchange: (e: Event) => { set((e.target as HTMLInputElement).checked); run(); } }), label);
  clear(opts,
    h('span', { class: 'd' }, '属性写成'), seg<XmlOpts['attrs']>([['at', '@属性名'], ['obj', '_attr 对象'], ['drop', '忽略']], () => o.attrs, (v) => { o.attrs = v; run(); }),
    ck('单个节点也写成数组', () => o.arrays, (v) => (o.arrays = v), '同名节点多个时总是合成数组；勾上后只有一个也写成数组，方便程序统一处理'),
    ck('保留命名空间前缀', () => o.keepNs, (v) => (o.keepNs = v)),
    ck('数字/布尔转类型', () => o.types, (v) => (o.types = v), '"2" 变成 2，"true" 变成 true'),
    h('span', { class: 'd' }, '缩进'), seg<'2' | '4'>([['2', '2'], ['4', '4']], () => String(o.indent) as '2' | '4', (v) => { o.indent = Number(v); run(); }));
  const mkDir = () => seg<'x2j' | 'j2x'>([['x2j', 'XML → JSON'], ['j2x', 'JSON → XML']], () => dir, (v) => { dir = v; ph(); run(); });
  let dirSeg = mkDir();
  return h('div', { class: 'tl-tool' },
    head('JSON ⇄ XML', '对接老系统、WebService 时用；只在本机转换'),
    h('div', { class: 'tl-bar' },
      dirSeg,
      opts, h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => {
        if (!last) return;
        input.value = last; dir = dir === 'x2j' ? 'j2x' : 'x2j';
        const n = mkDir(); dirSeg.replaceWith(n); dirSeg = n;
        ph(); run();
      } }, '⇅ 结果放回输入'),
      h('button', { class: 'btn pri', onclick: () => (last ? copy(last) : toast('没有结果可复制', 'err')) }, '复制结果')),
    h('div', { class: 'tl-two' },
      h('div', { class: 'tl-pane' }, h('div', { class: 'tl-lab' }, '输入', h('span', { class: 'd' }, '粘贴 / 拖入文件')), input),
      h('div', { class: 'tl-pane' }, h('div', { class: 'tl-lab' }, '结果', status), outBox)),
    h('div', { class: 'tl-st d' }, '不会加载外部实体（DTD / XXE），带 DOCTYPE 定义的 XML 会直接拒绝。'));
}

// =============================================================== CSV → SQL
function csvTool(): HTMLElement {
  let dialect = 'mysql' as Dialect;
  let mode = 'insert' as 'insert' | 'create' | 'update';
  let batch = 100;
  let emptyAs: 'null' | 'empty' = 'null';
  let types: ColType[] = [];
  let key = 0;
  let header: string[] = [], rows: string[][] = [];
  let srcName = '';
  const table = h('input', { class: 'in mono', value: 't_import', spellcheck: false, style: { width: '160px' } }) as HTMLInputElement;
  const input = area('粘贴 CSV（第一行是列名），或者拖进 .csv 文件；Excel 里选中复制再粘贴也行（Tab 分隔）', 6);
  const grid = h('div');
  const sqlBox = h('pre', { class: 'tl-code tl-sql' });
  const status = h('span', { class: 'tl-st' });
  const keyBar = h('span', { class: 'tl-bar' });
  let sql = '';

  const parse = (text: string) => {
    const r = parseCsv(text);
    header = (r.rows[0] ?? []).map((x, i) => x.trim() || `col${i + 1}`);
    rows = r.rows.slice(1);
    types = header.map((_, i) => guessType(rows.slice(0, 1000).map((x) => x[i] ?? '')));
    if (key >= header.length) key = 0;
  };
  const paintGrid = () => {
    if (!header.length) { clear(grid); return; }
    const cols = `repeat(${header.length}, minmax(120px, 1fr))`;
    const typeSel = (i: number) => h('select', { class: `tl-type t-${types[i]}`, onchange: (e: Event) => { types[i] = (e.target as HTMLSelectElement).value as ColType; paintGrid(); gen(); } },
      (Object.keys(COL_LABEL) as ColType[]).map((t) => h('option', { value: t, selected: t === types[i] }, COL_LABEL[t])));
    const cell = (v: string | undefined) => (v === '' || v === undefined
      ? h('span', { class: 'd' }, emptyAs === 'null' ? '（空）→ NULL' : "（空）→ ''")
      : h('span', { class: 'mono' }, v.length > 80 ? `${v.slice(0, 80)}…` : v));
    clear(grid, h('div', { class: 'tl-tbl tl-csv' },
      h('div', { class: 'tl-tr tl-th', style: { gridTemplateColumns: cols } }, header.map((c, i) => h('span', null, h('span', { class: 'mono' }, c), ' ', typeSel(i)))),
      rows.slice(0, 5).map((r) => h('div', { class: 'tl-tr', style: { gridTemplateColumns: cols } }, header.map((_, i) => cell(r[i])))),
      rows.length > 5 && h('div', { class: 'tl-tr d', style: { gridTemplateColumns: '1fr' } }, `… 还有 ${rows.length - 5} 行`)));
    clear(keyBar, mode === 'update' && [h('span', { class: 'd' }, '按哪一列匹配'),
      h('select', { class: 'in', style: { width: 'auto' }, onchange: (e: Event) => { key = Number((e.target as HTMLSelectElement).value); gen(); } },
        header.map((c, i) => h('option', { value: String(i), selected: i === key }, c)))]);
  };
  const gen = () => {
    sql = '';
    sqlBox.textContent = '';
    if (!header.length) { status.textContent = ''; return; }
    if (!rows.length) { status.className = 'tl-st y'; status.textContent = '只有表头，没有数据行'; return; }
    try {
      sql = csvToSql(header, rows, { table: table.value.trim(), dialect, mode, batch, emptyAs, types, key });
      const shown = sql.length > 200_000 ? `${sql.slice(0, 200_000)}\n-- …（太长只显示前面一部分，复制和另存为是完整的）` : sql;
      paintSql(sqlBox, shown);
      const bad = header.map((_, i) => i).filter((i) => rows.some((r) => r.length !== header.length)).length;
      status.className = 'tl-st ok';
      status.textContent = `✓ ${rows.length} 行 · ${header.length} 列${srcName ? ` · ${srcName}` : ''}`;
      if (bad) { status.className = 'tl-st y'; status.textContent += ' · ⚠ 有些行的列数和表头对不上，缺的按空处理'; }
    } catch (e: any) { status.className = 'tl-st bad'; status.textContent = `✕ ${e.message}`; }
  };
  const all = () => { parse(input.value); paintGrid(); gen(); };
  input.addEventListener('input', () => { srcName = ''; all(); });
  table.addEventListener('input', gen);
  const loadFile = async (f: { name: string; bytes: Uint8Array } | null) => {
    if (!f) return;
    const g = guessEncoding(f.bytes); // GBK CSV from Excel is the common case
    input.value = g.text.replace(/^﻿/, '');
    srcName = `${f.name}（${ENCODINGS.find((e) => e.id === g.enc)!.label}）`;
    if (table.value === 't_import') {
      // Chinese file names (设备清单.csv) would become "____"; only ASCII names make a sensible table name.
      const base = f.name.replace(/\.[^.]+$/, '');
      table.value = /^[A-Za-z_][\w]*$/.test(base) ? base : 't_import';
    }
    all();
  };
  fileDrop(input, async (p) => loadFile(await readPath(p, 50)));
  const modeSeg = seg<typeof mode>([['insert', 'INSERT'], ['create', 'INSERT + 建表'], ['update', 'UPDATE（按主键）']], () => mode, (v) => { mode = v; paintGrid(); gen(); });
  return h('div', { class: 'tl-tool' },
    head('CSV → SQL', '支持逗号 / Tab / 分号分隔，GBK 编码的 CSV 自动识别'),
    h('div', { class: 'tl-bar' },
      fileBtn('拖入 CSV / 选择文件', async () => loadFile(await readPicked('选择 CSV 文件', ['csv', 'tsv', 'txt'], 50))),
      h('span', { class: 'd' }, '数据库'), seg<Dialect>([['mysql', 'MySQL'], ['pg', 'PostgreSQL'], ['oracle', '达梦 / Oracle']], () => dialect, (v) => { dialect = v; gen(); }),
      h('span', { class: 'd' }, '表名'), table,
      h('span', { class: 'd' }, '生成'), modeSeg, keyBar),
    input, grid, sqlBox,
    h('div', { class: 'tl-bar' }, status,
      h('span', { class: 'd' }, '空单元格'), seg<'null' | 'empty'>([['null', 'NULL'], ['empty', '空字符串']], () => emptyAs, (v) => { emptyAs = v; paintGrid(); gen(); }),
      h('span', { class: 'd' }, '每条 INSERT'), seg<'1' | '100' | '1000'>([['1', '1 行'], ['100', '100 行'], ['1000', '1000 行']], () => String(batch) as any, (v) => { batch = Number(v); gen(); }),
      dialect === 'oracle' && h('span', { class: 'd' }, '（Oracle / 达梦固定 1 行一条）'),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: () => (sql ? copy(sql) : toast('还没有生成 SQL', 'err')) }, '复制'),
      h('button', { class: 'btn pri', onclick: async () => { if (!sql) return toast('还没有生成 SQL', 'err'); const p = await sd().tools.saveText(`${table.value.trim() || 'import'}.sql`, sql, 'utf-8'); if (p) toast(`已保存到 ${p}`, 'ok'); } }, '另存为 .sql')),
    h('div', { class: 'tl-st d' }, '字符串里的单引号会正确转义，表名列名加引号，不会因为数据内容生成注入或语法错误的 SQL。'));
}
function paintSql(pre: HTMLElement, s: string) {
  const re = /('(?:[^']|'')*')|\b(INSERT|INTO|VALUES|CREATE|TABLE|UPDATE|SET|WHERE|NULL|TRUE|FALSE|TO_TIMESTAMP|TO_DATE)\b/g;
  let last = 0, m: RegExpExecArray | null;
  if (s.length > 50_000) { pre.textContent = s; return; }
  while ((m = re.exec(s))) {
    if (m.index > last) pre.append(s.slice(last, m.index));
    pre.append(h('span', { class: m[1] ? 'cs' : 'kw' }, m[0]));
    last = re.lastIndex;
  }
  pre.append(s.slice(last));
}

// =============================================================== 正则测试
function regexTool(): HTMLElement {
  const flags = new Set(['g']);
  const pat = h('input', { class: 'in mono tl-rx', placeholder: '正则表达式，比如 (\\d{4}-\\d{2}-\\d{2} [\\d:]+) (ERROR|WARN)', spellcheck: false }) as HTMLInputElement;
  const text = h('textarea', { class: 'tl-in tl-rx-ta', spellcheck: false, placeholder: '测试文本：粘贴几行日志或数据' }) as HTMLTextAreaElement;
  const hl = h('pre', { class: 'tl-rx-hl', 'aria-hidden': 'true' });
  const repl = h('input', { class: 'in mono', placeholder: '$1 $2 或 $<名字>（可选）', spellcheck: false }) as HTMLInputElement;
  const replOut = h('div');
  const table = h('div');
  const count = h('span', { class: 'tl-st' });
  const notes = h('div');
  const err = h('div');
  const paintHl = (matches: { index: number; end: number; groups: (string | undefined)[] }[]) => {
    clear(hl);
    const s = text.value;
    let last = 0;
    for (const [i, m] of matches.entries()) {
      if (m.end <= last) continue;
      hl.append(s.slice(last, m.index), h('mark', { class: `m${i % 2}` }, s.slice(m.index, m.end) || '​'));
      last = m.end;
    }
    hl.append(s.slice(last) + '\n');
  };
  const run = () => {
    clear(err); clear(table); clear(replOut); clear(notes);
    count.textContent = '';
    const ns = regexCompatNotes(pat.value);
    if (ns.length) notes.append(h('div', { class: 'tl-warn' }, ns.map((n) => h('div', null, '⚠ ', n))));
    const r = runRegex(pat.value, [...flags].join(''), text.value, repl.value ? repl.value : undefined);
    if (!r.ok) { paintHl([]); err.append(h('div', { class: 'tl-st bad' }, `✕ ${r.error}`)); return; }
    paintHl(r.matches);
    if (!pat.value) return;
    count.className = `tl-st ${r.matches.length ? 'ok' : 'y'}`;
    count.textContent = r.matches.length ? `✓ ${r.matches.length}${r.truncated ? '+' : ''} 处匹配` : '没有匹配';
    if (r.matches.length) {
      const ng = Math.max(0, ...r.matches.map((m) => m.groups.length));
      const names = r.matches[0].named ? Object.keys(r.matches[0].named) : [];
      const cols = `40px ${ng ? `repeat(${ng}, minmax(100px,1fr))` : '1fr'}`;
      table.append(h('div', { class: 'tl-tbl' },
        h('div', { class: 'tl-tr tl-th', style: { gridTemplateColumns: cols } }, h('span', null, '#'),
          ng ? Array.from({ length: ng }, (_, i) => h('span', null, names[i] ? `${names[i]}（分组 ${i + 1}）` : `分组 ${i + 1}`)) : h('span', null, '匹配内容')),
        r.matches.slice(0, 200).map((m, i) => h('div', { class: 'tl-tr', style: { gridTemplateColumns: cols } }, h('span', { class: 'd' }, String(i + 1)),
          ng ? m.groups.map((g) => h('span', { class: g === undefined ? 'd mono' : 'mono' }, g ?? '（没匹配到）')) : h('span', { class: 'mono' }, m.text))),
        r.matches.length > 200 && h('div', { class: 'tl-tr d', style: { gridTemplateColumns: '1fr' } }, `只列出前 200 处`)));
    }
    if (r.replaced !== undefined) replOut.append(h('div', { class: 'tl-lab', style: { marginTop: '4px' } }, '替换结果', copyBtn(() => r.replaced!)),
      h('pre', { class: 'tl-code tl-mini', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, r.replaced));
  };
  for (const el of [pat, text, repl]) el.addEventListener('input', run);
  text.addEventListener('scroll', () => { hl.scrollTop = text.scrollTop; hl.scrollLeft = text.scrollLeft; });
  const flagSeg = h('span', { class: 'tl-seg' });
  const paintFlags = () => clear(flagSeg, ([['g', 'g 全局'], ['i', 'i 忽略大小写'], ['m', 'm 多行'], ['s', 's 点匹配换行']] as const).map(([f, l]) =>
    h('span', { class: flags.has(f) ? 'on' : '', onclick: () => { flags.has(f) ? flags.delete(f) : flags.add(f); paintFlags(); run(); } }, l)));
  paintFlags();
  const insert = (re: string) => {
    const a = pat.selectionStart ?? pat.value.length, b = pat.selectionEnd ?? a;
    pat.value = pat.value.slice(0, a) + re + pat.value.slice(b);
    pat.focus(); pat.setSelectionRange(a + re.length, a + re.length); run();
  };
  run();
  return h('div', { class: 'tl-tool' },
    head('正则测试', '按 JavaScript 语法；和 Java / Python 不一样的写法会提示'),
    h('div', { class: 'tl-bar' }, h('span', { class: 'grow', style: { display: 'flex' } }, pat), flagSeg),
    h('div', { class: 'tl-bar' }, h('span', { class: 'd' }, '常用：'), REGEX_SNIPPETS.map((s) => h('button', { class: 'btn sm', title: s.re, onclick: () => insert(s.re) }, s.label))),
    err, notes,
    h('div', { class: 'tl-lab' }, '测试文本', count),
    h('div', { class: 'tl-rx-box' }, hl, text),
    table,
    h('div', { class: 'tl-bar' }, h('span', { class: 'd' }, '替换为'), h('span', { class: 'grow', style: { display: 'flex' } }, repl)),
    replOut);
}

// =============================================================== 证书解析
function certTool(): HTMLElement {
  const input = area('把 PEM 贴在这里（-----BEGIN CERTIFICATE----- 开头，可以一次贴整条证书链），或者拖进 .crt / .cer / .pem / .der / .p7b 文件', 5);
  const out = h('div');
  let res: ParseResult | null = null;
  let sel = 0;
  let host = '';
  let srcName = '';
  const fmtD = (iso: string) => iso.slice(0, 10);
  const fmtT = (iso: string) => new Date(iso).toLocaleString('zh-CN', { hour12: false });
  const role = (c: CertSummary) => (c.selfSigned ? '根证书' : c.isCA ? '中间证书' : '服务器证书');
  const left = (c: CertSummary) => (c.expired ? h('span', { class: 'bad' }, `已过期 ${-c.daysLeft} 天`) : c.notYetValid ? h('span', { class: 'y' }, '还没生效')
    : h('span', { class: c.daysLeft <= 30 ? 'y' : 'ok' }, `剩 ${c.daysLeft} 天`));
  const paint = () => {
    clear(out);
    if (!res) return;
    const { certs, chain } = res;
    const c = certs[sel];
    const link = chain[sel];
    const hasRoot = certs.some((x) => x.selfSigned);
    const list = h('div', { class: 'tl-tbl' },
      h('div', { class: 'tl-tr tl-th', style: { gridTemplateColumns: '28px 1fr 190px 240px' } }, h('span'), h('span', null, `证书链（${certs.length} 张）${srcName ? ` · ${srcName}` : ''}`), h('span', null, '过期时间'), h('span', null, '校验')),
      certs.map((x, i) => {
        const l = chain[i];
        return h('div', { class: `tl-tr click ${i === sel ? 'best' : ''}`, style: { gridTemplateColumns: '28px 1fr 190px 240px' }, onclick: () => { sel = i; paint(); } },
          h('span', { class: 'd' }, String(i + 1)),
          h('span', null, h('b', null, x.subjectCN), ' ', h('span', { class: 'd' }, role(x)), x.gm && h('span', { class: 'tl-tag ok' }, '国密')),
          h('span', null, h('span', { class: x.expired ? 'bad' : x.daysLeft <= 30 ? 'y' : '' }, fmtD(x.notAfter)), ' ', left(x)),
          h('span', { class: l.verified === false ? 'bad' : l.verified ? 'ok' : 'd' }, l.parent === null && !x.selfSigned && hasRoot ? l.note : l.parent === null && !x.selfSigned ? '链里没有上级证书' : l.note));
      }));
    const usage = [...(c.extUsage ?? []), ...(c.keyUsage ?? [])];
    const sans = [...c.san.dns, ...c.san.ip];
    const hostIn = h('input', { class: 'in mono', value: host, placeholder: '域名或 IP', spellcheck: false, style: { width: '200px' } }) as HTMLInputElement;
    const verdict = h('span');
    const check = () => {
      host = hostIn.value;
      clear(verdict);
      if (!host.trim()) return;
      const ok = coversHost(c, host);
      clear(verdict, h('span', { class: ok ? 'ok' : 'bad' }, ok ? '✓ 这个地址在证书里' : '✕ 证书里没有这个地址，浏览器会报证书错误'));
    };
    hostIn.addEventListener('input', check);
    check();
    const warn = c.expired ? `这张证书已经过期 ${-c.daysLeft} 天。` : c.notYetValid ? '这张证书还没到生效时间。' : c.daysLeft <= 30 ? `这张证书 ${c.daysLeft} 天后过期。` : '';
    out.append(list,
      kv([
        ['使用者', c.subject, () => c.subject],
        ['颁发者', c.issuer, () => c.issuer],
        ['有效期', h('span', null, `${fmtT(c.notBefore)} → `, h('span', { class: c.expired ? 'bad' : c.daysLeft <= 30 ? 'y' : '' }, fmtT(c.notAfter)), ' （', left(c), '）')],
        ['算法', h('span', null, `${c.keyAlg} 公钥 · ${c.sigAlg} 签名 `, c.gm && h('span', { class: 'tl-tag ok' }, '国密'))],
        ['绑定的域名 / IP', sans.length ? sans.join('  ') : `（没有 SAN，只有 CN=${c.subjectCN}）`, sans.length ? () => sans.join('\n') : undefined],
        ['序列号', c.serial, () => c.serial],
        ['指纹 SHA-256', c.sha256, () => c.sha256],
        ['指纹 SHA-1', c.sha1, () => c.sha1],
        ...(usage.length ? [['用途', usage.join(' · ')] as [string, string]] : []),
        ['链路', link.note],
      ]),
      h('div', { class: `tl-warn ${warn ? '' : 'ok'}` }, warn && h('span', null, `⚠ ${warn}`), h('b', { style: { marginLeft: warn ? '14px' : '0' } }, '检查域名：'), ' ', hostIn, ' ', verdict),
      res.warnings.length > 1 ? h('div', { class: 'tl-st y' }, res.warnings.map((w) => h('div', null, `⚠ ${w}`))) : '',
      c.gm ? h('div', { class: 'tl-st d' }, '国密 SM2 证书：内容都能解析；签名是否有效本工具暂不校验（不联网，也不查吊销状态）。') : '');
  };
  const parse = async (v: string | Uint8Array) => {
    const r = await sd().tools.parseCert(v);
    if (!r.ok) { res = null; clear(out, h('div', { class: 'tl-st bad' }, `✕ ${r.error}`)); return; }
    res = r.value; sel = 0; paint();
  };
  input.addEventListener('input', () => { srcName = ''; if (input.value.trim()) parse(input.value); else { res = null; clear(out); } });
  const loadFile = async (f: { name: string; bytes: Uint8Array } | null) => {
    if (!f) return;
    srcName = f.name;
    const isText = new TextDecoder().decode(f.bytes.subarray(0, 100)).includes('-----BEGIN');
    input.value = isText ? new TextDecoder().decode(f.bytes) : `（${f.name}：二进制 DER 格式，${f.bytes.length} 字节）`;
    parse(f.bytes);
  };
  fileDrop(input, async (p) => loadFile(await readPath(p, 2)));
  return h('div', { class: 'tl-tool' },
    head('证书解析', 'RSA · ECC · 国密 SM2  |  PEM · DER · P7B · 证书链'),
    h('div', { class: 'tl-bar' },
      fileBtn('拖入文件 / 选择文件', async () => loadFile(await readPicked('选择证书文件', ['crt', 'cer', 'pem', 'der', 'p7b', 'p7c'], 2))),
      h('span', { class: 'd' }, '或者把 PEM 贴到下面'), h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: async () => {
        if (!res) return toast('还没有解析出证书', 'err');
        const p = await sd().tools.saveText(`${res.certs[0].subjectCN.replace(/[^\w.-]/g, '_') || 'cert'}.pem`, res.certs.map((c) => c.pem).join(''), 'utf-8');
        if (p) toast(`已保存到 ${p}`, 'ok');
      } }, '导出为 PEM')),
    input, out);
}

export const TOOLS2: Record<Tool2Id, () => HTMLElement> = { gbk: gbkTool, xml: xmlTool, csv: csvTool, regex: regexTool, cert: certTool, cron: cronTool, md: mdTool };
