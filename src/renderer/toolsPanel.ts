import { javaTool } from './javaTool';
import { h, clear, toast, contextMenu } from './util';
import { paintJson } from './codeEditor';
import { netProbeView, type NetProbeOpts } from './netProbe';
import { copy, copyBtn, area, seg, kv, head, acceptDrop } from './toolKit';
import { TOOLS2, type Tool2Id } from './toolsPanel2';
import { pkgTool } from './pkgTool';
import {
  b64decode, b64encode, diffLines, fmtDate, fmtUtc, inSubnet, jsonTool, jwtDecode, parseTime, relative, remaining,
  sameHash, subnet, timestampHint, urlDecode, urlEncode, md5Hex, type JsonMode,
} from '../main/tools';

/**
 * 工具箱 (design/v26-tools.html). Everything runs locally; nothing is sent anywhere or saved to disk.
 * Inputs live only in this tab's memory and are gone when the tab closes.
 */
type ToolId = 'pkgs' | 'java' | 'net' | 'json' | 'diff' | 'b64' | 'url' | 'jwt' | 'hash' | 'time' | 'subnet' | Tool2Id;
const TOOLS: { id: ToolId; group: string; icon: string; name: string; keys: string; isNew?: boolean }[] = [
  { id: 'pkgs', group: '下载', icon: '⇩', name: '软件下载', keys: '下载 软件 工具包 安装包 离线 rpm wireshark notepad 7zip jdk k3s docker 上传 服务器 package', isNew: true },
  { id: 'java', group: '诊断', icon: 'J', name: 'Java 诊断', keys: 'java jvm jstack jmap jcmd 线程 dump 死锁 崩溃 hs_err gc 内存 泄漏 oom 异常 堆栈 thread deadlock crash', isNew: true },
  { id: 'net', group: '网络', icon: '◎', name: '网络探测', keys: 'ping telnet 端口 port dns 探测 网络 通不通 nc' },
  { id: 'json', group: '格式', icon: '{ }', name: 'JSON 格式化', keys: 'json 格式化 压缩 转义' },
  { id: 'xml', group: '格式', icon: '⇄X', name: 'JSON ⇄ XML', keys: 'xml json 转换 soap webservice', isNew: true },
  { id: 'md', group: '格式', icon: 'MD', name: 'Markdown', keys: 'markdown md 文档 预览 readme 表格 富文本 pdf html 导出 部署说明', isNew: true },
  { id: 'diff', group: '格式', icon: '⇆', name: '文本对比', keys: 'diff 对比 比较 差异' },
  { id: 'regex', group: '格式', icon: '.*', name: '正则测试', keys: 'regex 正则 匹配 替换 regexp', isNew: true },
  { id: 'b64', group: '编码', icon: 'B64', name: 'Base64', keys: 'base64 编码 解码' },
  { id: 'url', group: '编码', icon: '%', name: 'URL 编解码', keys: 'url encode decode 编码 参数' },
  { id: 'gbk', group: '编码', icon: 'GBK', name: 'GBK / 编码转换', keys: 'gbk utf8 utf-8 乱码 编码 gb2312 gb18030 big5 字符集', isNew: true },
  { id: 'jwt', group: '编码', icon: 'JWT', name: 'JWT 解码', keys: 'jwt token 令牌' },
  { id: 'hash', group: '编码', icon: '#', name: '哈希 MD5/SHA', keys: 'hash md5 sha1 sha256 哈希 校验' },
  { id: 'cert', group: '证书', icon: '🔒', name: '证书解析', keys: 'cert 证书 pem crt cer der x509 ssl tls 国密 sm2 过期 证书链', isNew: true },
  { id: 'csv', group: '转换', icon: 'CSV', name: 'CSV → SQL', keys: 'csv sql insert excel 导入 表格 update', isNew: true },
  { id: 'cron', group: '转换', icon: '⏰', name: 'Cron 表达式', keys: 'cron crontab quartz spring scheduled xxl-job 定时 定时任务 计划任务 表达式', isNew: true },
  { id: 'time', group: '转换', icon: '⏱', name: '时间戳', keys: 'time timestamp 时间戳 日期' },
  { id: 'subnet', group: '转换', icon: '🖧', name: '子网计算', keys: 'subnet cidr ip 掩码 网段 子网' },
];
/** 「新」 badge until the tool has been opened once (remembered per machine). */
const SEEN_KEY = 'sd.tools.seen';
const seen = new Set<string>((() => { try { return JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]'); } catch { return []; } })());
const markSeen = (id: string) => { if (seen.has(id)) return; seen.add(id); localStorage.setItem(SEEN_KEY, JSON.stringify([...seen])); };


/** Prefill for the 网络探测 tool, set by openToolbox() right before the panel is built. */
let netPrefill: NetProbeOpts = {};

export const toolName = (id: string) => TOOLS.find((t) => t.id === id)?.name ?? '工具箱';
export type ToolsHooks = { onTool?: (id: ToolId, name: string) => void; openNew?: (id: ToolId) => void };

export function toolsPanel(open: ToolId = 'json', prefill: NetProbeOpts = {}, hooks: ToolsHooks = {}): HTMLElement {
  netPrefill = prefill;
  let cur: ToolId = open;
  const work = h('div', { class: 'tl-work' });
  const list = h('div', { class: 'tl-list' });
  const search = h('input', { class: 'in tl-search', placeholder: '⌕ 搜工具', spellcheck: false }) as HTMLInputElement;
  // Each tool keeps its own state while the tab is open.
  const built = new Map<ToolId, HTMLElement>();
  const drawList = () => {
    const q = search.value.trim().toLowerCase();
    const shown = TOOLS.filter((t) => !q || `${t.name} ${t.keys}`.toLowerCase().includes(q));
    const groups = [...new Set(shown.map((t) => t.group))];
    clear(list, groups.map((g) => [h('div', { class: 'tl-g' }, g), shown.filter((t) => t.group === g).map((t) =>
      h('div', {
        class: `tl-it ${t.id === cur ? 'on' : ''}`, title: hooks.openNew ? '右键或 Ctrl+点击：在新标签打开' : undefined,
        onclick: (e: MouseEvent) => { if (hooks.openNew && (e.ctrlKey || e.metaKey)) return hooks.openNew(t.id); cur = t.id; drawList(); show(); },
        onauxclick: (e: MouseEvent) => { if (e.button === 1 && hooks.openNew) { e.preventDefault(); hooks.openNew(t.id); } },
        oncontextmenu: (e: MouseEvent) => {
          if (!hooks.openNew) return;
          e.preventDefault();
          contextMenu(e.clientX, e.clientY, [{ label: '打开', act: () => { cur = t.id; drawList(); show(); } }, { label: '在新标签打开', act: () => hooks.openNew!(t.id) }]);
        },
      }, h('i', null, t.icon), h('span', { class: 'nm' }, t.name),
        t.isNew && !seen.has(t.id) && t.id !== cur && h('span', { class: 'tl-new' }, '新')))]),
    !shown.length && h('div', { class: 'd', style: { padding: '8px', fontSize: '12px' } }, '没有找到'));
  };
  const show = () => {
    markSeen(cur);
    hooks.onTool?.(cur, toolName(cur));
    if (!built.has(cur)) built.set(cur, BUILD[cur]());
    clear(work, built.get(cur)!);
    (work.querySelector('textarea, input') as HTMLElement | null)?.focus();
  };
  search.addEventListener('input', drawList);
  search.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const first = list.querySelector('.tl-it') as HTMLElement | null;
    first?.click();
  });
  drawList(); show();
  const newTab = hooks.openNew && h('div', { class: 'tl-newbar' },
    h('button', { type: 'button', class: 'tl-newtab', title: '再开一个工具箱标签，两个工具同时用（也可以右键工具或标签）', onclick: () => hooks.openNew!('json') },
      h('span', { class: 'tl-plus' }, '＋'), '新建工具箱标签'),
    h('div', { class: 'tl-newhint' }, '右键工具 · Ctrl+点击：在新标签打开'));
  return h('div', { class: 'tl' }, h('div', { class: 'tl-side' }, search, h('div', { class: 'tl-scroll' }, list), newTab), work,
    h('div', { class: 'tl-foot' }, '工具箱：除「软件下载」外都在本机处理，不联网，关掉标签页内容就没了。'));
}

// ---------------------------------------------------------------- tools
const BUILD: Record<ToolId, () => HTMLElement> = {
  ...TOOLS2,
  pkgs: () => pkgTool(),
  java: () => javaTool(),
  net: () => h('div', { class: 'tl-tool' },
    head('网络探测', 'Ping、端口通不通、DNS 解析 —— 可以从本机，也可以从已连上的服务器'),
    netProbeView(netPrefill)),

  json() {
    let mode: JsonMode = 'format';
    let indent: 2 | 4 | '\t' = 2;
    let sort = false;
    const input = area('粘贴 JSON，或者把文件拖进来', 18);
    const outBox = h('div', { class: 'tl-out mono' });
    const status = h('span', { class: 'tl-st' });
    let last = '';
    const run = () => {
      const r = jsonTool(input.value, mode, indent, sort);
      clear(outBox);
      if (!r.ok) {
        last = '';
        status.className = 'tl-st bad';
        status.textContent = `✕ 第 ${r.error.line} 行第 ${r.error.col} 列：${r.error.message}`;
        // Show the offending line with a caret.
        const lines = input.value.split('\n');
        const L = lines[r.error.line - 1] ?? '';
        outBox.append(h('div', { class: 'tl-errline' }, h('div', { class: 'd' }, `第 ${r.error.line} 行`), h('pre', null, L), h('pre', { class: 'bad' }, `${' '.repeat(Math.max(0, r.error.col - 1))}^`)));
        return;
      }
      last = r.out;
      if (!input.value.trim()) { status.textContent = ''; return; }
      status.className = 'tl-st ok';
      status.textContent = mode === 'escape' || mode === 'unescape' ? `✓ ${r.out.length} 个字符` : `✓ 合法 JSON · ${r.depth} 层 · ${new TextEncoder().encode(r.out).length} 字节`;
      if (mode === 'format' || mode === 'minify') {
        const lines = r.out.split('\n');
        const big = r.out.length > 300_000;
        const gut = h('div', { class: 'tl-gut' }, lines.map((_, i) => h('div', null, String(i + 1))));
        const code = h('pre', { class: 'tl-code' });
        if (big) code.textContent = r.out;
        else lines.forEach((l, i) => {
          paintJson(code, l);
          // Timestamp hint after numbers that look like unix times.
          const m = /:\s*(\d{10}|\d{13}),?\s*$/.exec(l);
          const hint = m && timestampHint(Number(m[1]));
          if (hint) code.append(h('span', { class: 'tl-hint' }, `  // ${hint}`));
          if (i < lines.length - 1) code.append('\n');
        });
        outBox.append(h('div', { class: 'tl-json' }, gut, code));
      } else outBox.append(h('pre', { class: 'tl-code' }, r.out));
    };
    input.addEventListener('input', run);
    acceptDrop(input, run);
    const rerun = (f: () => void) => () => { f(); run(); };
    return h('div', { class: 'tl-tool' },
      head('JSON 格式化', '粘贴进左边，右边实时出结果'),
      h('div', { class: 'tl-bar' },
        seg<JsonMode>([['format', '格式化'], ['minify', '压缩'], ['escape', '转义字符串'], ['unescape', '去转义']], () => mode, (v) => { mode = v; run(); }),
        seg<'2' | '4' | 't'>([['2', '缩进 2'], ['4', '4'], ['t', 'Tab']], () => (indent === '\t' ? 't' : String(indent)) as any, (v) => { indent = v === 't' ? '\t' : (Number(v) as 2 | 4); run(); }),
        h('label', { class: 'tl-ck' }, h('input', { type: 'checkbox', onchange: (e: Event) => rerun(() => (sort = (e.target as HTMLInputElement).checked))() }), '键排序'),
        h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => { input.value = ''; run(); input.focus(); } }, '清空'),
        h('button', { class: 'btn pri', onclick: () => (last ? copy(last) : toast('没有结果可复制', 'err')) }, '复制结果')),
      h('div', { class: 'tl-two' }, h('div', { class: 'tl-pane' }, h('div', { class: 'tl-lab' }, '输入', h('span', { class: 'd' }, '粘贴 / 拖入文件')), input),
        h('div', { class: 'tl-pane' }, h('div', { class: 'tl-lab' }, '结果', status), outBox)));
  },

  diff() {
    let ignore = false;
    const a = area('原来的内容（左）', 14), b = area('新的内容（右）', 14);
    const out = h('div', { class: 'tl-diff mono' });
    const stat = h('span', { class: 'tl-st' });
    const run = () => {
      if (!a.value && !b.value) { clear(out); stat.textContent = ''; return; }
      const r = diffLines(a.value, b.value, ignore);
      if (r.tooBig) { clear(out, h('div', { class: 'bad', style: { padding: '10px' } }, '内容太多，超过对比上限（两边行数相乘不超过 400 万）')); return; }
      stat.className = `tl-st ${r.added || r.removed ? 'y' : 'ok'}`;
      stat.textContent = r.added || r.removed ? `${r.removed} 行删除 · ${r.added} 行新增` : '✓ 完全一样';
      clear(out, r.lines.map((l) => h('div', { class: l.op === '-' ? 'del' : l.op === '+' ? 'add' : '' },
        h('span', { class: 'ln' }, l.a ? String(l.a) : ''), h('span', { class: 'ln' }, l.b ? String(l.b) : ''), h('span', { class: 'op' }, l.op), l.text)));
    };
    for (const t of [a, b]) { t.addEventListener('input', run); acceptDrop(t, run); }
    return h('div', { class: 'tl-tool' },
      head('文本对比', '按行对比两份内容（配置文件、接口返回…），可以拖文件进来'),
      h('div', { class: 'tl-bar' }, seg<'line' | 'ws'>([['line', '按行'], ['ws', '忽略空格']], () => (ignore ? 'ws' : 'line'), (v) => { ignore = v === 'ws'; run(); }), stat,
        h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { const x = a.value; a.value = b.value; b.value = x; run(); } }, '左右交换')),
      h('div', { class: 'tl-two' }, a, b), out);
  },

  b64() {
    let mode: 'dec' | 'enc' = 'dec';
    let urlSafe = false;
    let bytes: Uint8Array | null = null;
    const input = area('粘贴要解码的 Base64', 6);
    const out = area('', 6); out.readOnly = true;
    const note = h('div', { class: 'tl-st' });
    const run = () => {
      bytes = null; clear(note);
      if (!input.value) { out.value = ''; return; }
      if (mode === 'enc') { out.value = b64encode(input.value, urlSafe); note.className = 'tl-st d'; note.textContent = `${out.value.length} 个字符`; return; }
      const r = b64decode(input.value);
      if (!r.ok) { out.value = ''; note.className = 'tl-st bad'; note.textContent = `✕ ${r.error}`; return; }
      if ('binary' in r) {
        bytes = r.binary; out.value = r.hex;
        note.className = 'tl-st y';
        clear(note, `解出来不是文本（${r.binary.length} 字节），上面是十六进制。`, h('span', { class: 'tl-cp', onclick: async () => { const p = await (window as any).sd.tools.saveBytes('decoded.bin', bytes); if (p) toast(`已保存到 ${p}`, 'ok'); } }, '另存为文件'));
        return;
      }
      out.value = r.text;
      note.className = 'tl-st ok';
      clear(note, `✓ ${r.text.length} 个字符`, r.isJson && h('span', { class: 'tl-cp', onclick: () => openTool?.('json', r.text) }, '→ 用 JSON 工具打开'));
    };
    input.addEventListener('input', run);
    const setMode = (v: 'dec' | 'enc') => { mode = v; input.placeholder = v === 'dec' ? '粘贴要解码的 Base64' : '输入要编码的文字'; run(); };
    return h('div', { class: 'tl-tool narrow' },
      head('Base64', '中文按 UTF-8 处理；解码时自动识别 URL 安全格式和缺少的 ='),
      h('div', { class: 'tl-bar' }, seg<'dec' | 'enc'>([['dec', '解码'], ['enc', '编码']], () => mode, setMode),
        seg<'std' | 'url'>([['std', '标准'], ['url', 'URL 安全']], () => (urlSafe ? 'url' : 'std'), (v) => { urlSafe = v === 'url'; run(); }),
        h('span', { class: 'grow' }), h('button', { class: 'btn', onclick: () => { if (!out.value || bytes) return; input.value = out.value; setMode(mode === 'dec' ? 'enc' : 'dec'); } }, '⇅ 结果放回输入')),
      input, h('div', { class: 'tl-arrow' }, '↓'), h('div', { class: 'tl-outwrap' }, out, copyBtn(() => out.value)), note);
  },

  url() {
    let mode: 'dec' | 'enc' = 'dec';
    const input = area('粘贴 URL 或要编码的参数值', 4);
    const out = area('', 4); out.readOnly = true;
    const params = h('div');
    const note = h('div', { class: 'tl-st' });
    const run = () => {
      clear(params); clear(note);
      if (!input.value) { out.value = ''; return; }
      if (mode === 'enc') { out.value = urlEncode(input.value); return; }
      const r = urlDecode(input.value);
      if (!r.ok) { out.value = ''; note.className = 'tl-st bad'; note.textContent = `✕ ${r.error}`; return; }
      out.value = r.text;
      if (r.params.length) clear(params, h('div', { class: 'tl-lab' }, `参数（${r.params.length} 个）`),
        h('div', { class: 'tl-ptbl' }, r.params.map(([k, v]) => h('div', { class: 'tl-ptr' }, h('span', { class: 'mono k' }, k), h('span', { class: 'mono' }, v), copyBtn(() => v)))));
    };
    input.addEventListener('input', run);
    return h('div', { class: 'tl-tool narrow' },
      head('URL 编解码', '解码整段 URL 时会把查询参数拆成表格'),
      h('div', { class: 'tl-bar' }, seg<'dec' | 'enc'>([['dec', '解码'], ['enc', '编码参数值']], () => mode, (v) => { mode = v; run(); })),
      input, h('div', { class: 'tl-arrow' }, '↓'), h('div', { class: 'tl-outwrap' }, out, copyBtn(() => out.value)), note, params);
  },

  jwt() {
    const input = area('粘贴 JWT（带不带 Bearer 都行）', 4);
    const out = h('div');
    const pretty = (v: unknown) => { const p = h('pre', { class: 'tl-code tl-mini' }); paintJson(p, JSON.stringify(v, null, 2)); return p; };
    const run = () => {
      clear(out);
      if (!input.value.trim()) return;
      const r = jwtDecode(input.value);
      if (!r.ok) return out.append(h('div', { class: 'tl-st bad' }, `✕ ${r.error}`));
      const i = r.info;
      const when = (s?: number) => (s ? `${fmtDate(new Date(s * 1000))}（${relative(s * 1000)}）` : '—');
      const left = i.exp ? remaining(i.exp) : null;
      out.append(
        kv([
          ['算法', i.alg ?? '—'],
          ['用户 sub', String(i.payload?.sub ?? '—'), i.payload?.sub ? () => String(i.payload.sub) : undefined],
          ['签发 iat', when(i.iat)],
          ['过期 exp', i.exp ? h('span', null, fmtDate(new Date(i.exp * 1000)), ' ', h('span', { class: left!.expired ? 'bad' : 'ok' }, left!.text)) : '没有过期时间'],
        ]),
        h('div', { class: 'tl-two', style: { marginTop: '10px' } },
          h('div', null, h('div', { class: 'tl-lab' }, '头部 header', copyBtn(() => JSON.stringify(i.header, null, 2))), pretty(i.header)),
          h('div', null, h('div', { class: 'tl-lab' }, '内容 payload', copyBtn(() => JSON.stringify(i.payload, null, 2))), pretty(i.payload))),
        h('div', { class: 'tl-warn' }, '只解码，不校验签名：不能用来判断这个 token 是不是真的、有没有被改过。'));
    };
    input.addEventListener('input', run);
    return h('div', { class: 'tl-tool narrow' }, head('JWT 解码', '看 token 里的内容和过期时间'), input, out);
  },

  hash() {
    let mode: 'text' | 'file' = 'text';
    const input = area('输入文字', 4);
    const fileBox = h('div', { class: 'tl-drop' }, '把文件拖到这里，或者点这里选文件');
    const out = h('div');
    const check = h('input', { class: 'in mono', placeholder: '粘贴对方给的哈希值核对（可选）', spellcheck: false }) as HTMLInputElement;
    const verdict = h('div', { class: 'tl-st' });
    let cur: { md5: string; sha1: string; sha256: string } | null = null;
    const paint = (label?: string) => {
      clear(out);
      if (!cur) return;
      out.append(label ? h('div', { class: 'd', style: { fontSize: '12px', margin: '6px 0' } }, label) : '',
        kv([['MD5', cur.md5, () => cur!.md5], ['SHA1', cur.sha1, () => cur!.sha1], ['SHA256', cur.sha256, () => cur!.sha256]]));
      compare();
    };
    const compare = () => {
      clear(verdict);
      if (!cur || !check.value.trim()) return;
      const hit = (['md5', 'sha1', 'sha256'] as const).find((k) => sameHash(check.value, cur![k]));
      verdict.className = `tl-st ${hit ? 'ok' : 'bad'}`;
      verdict.textContent = hit ? `✓ 和 ${hit.toUpperCase()} 一致` : '✕ 和这三个都不一致';
    };
    const textHash = async () => {
      if (!input.value) { cur = null; paint(); return; }
      const data = new TextEncoder().encode(input.value);
      const sha = async (a: string) => [...new Uint8Array(await crypto.subtle.digest(a, data))].map((b) => b.toString(16).padStart(2, '0')).join('');
      cur = { md5: md5Hex(data), sha1: await sha('SHA-1'), sha256: await sha('SHA-256') };
      paint();
    };
    const fileHash = async (p: string) => {
      clear(out, h('div', { class: 'd', style: { padding: '6px 0' } }, '计算中…'));
      try {
        const r = await (window as any).sd.tools.hashFile(p);
        cur = r; paint(`${r.name} · ${(r.size / 1048576).toFixed(2)} MB`);
      } catch (e: any) { clear(out, h('div', { class: 'tl-st bad' }, `✕ ${e.message}`)); }
    };
    input.addEventListener('input', textHash);
    check.addEventListener('input', compare);
    fileBox.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); fileBox.classList.add('over'); });
    fileBox.addEventListener('dragleave', () => fileBox.classList.remove('over'));
    fileBox.addEventListener('drop', (e) => {
      e.preventDefault(); e.stopPropagation(); fileBox.classList.remove('over');
      const f = e.dataTransfer?.files?.[0];
      if (f) fileHash((window as any).sd.pathOf(f));
    });
    fileBox.addEventListener('click', async () => { const p = await (window as any).sd.tools.pickHashFile(); if (p) fileHash(p); });
    const body = h('div');
    const setMode = (v: 'text' | 'file') => { mode = v; cur = null; clear(out); clear(verdict); clear(body, v === 'text' ? input : fileBox); };
    setMode('text');
    return h('div', { class: 'tl-tool narrow' },
      head('哈希 MD5 / SHA', '核对下载的安装包、对比文件是否一样'),
      h('div', { class: 'tl-bar' }, seg<'text' | 'file'>([['text', '文本'], ['file', '文件']], () => mode, setMode)),
      body, out, h('div', { class: 'tl-lab', style: { marginTop: '12px' } }, '核对'), check, verdict);
  },

  time() {
    const nowEl = h('span', { class: 'mono' });
    const tick = () => { nowEl.textContent = String(Math.floor(Date.now() / 1000)); };
    tick();
    const timer = setInterval(() => { if (!nowEl.isConnected) return clearInterval(timer); tick(); }, 1000);
    const a = h('input', { class: 'in mono', placeholder: '时间戳（秒或毫秒）', spellcheck: false }) as HTMLInputElement;
    const aOut = h('div');
    const b = h('input', { class: 'in mono', placeholder: '2026-11-26 11:01:36（也能粘日志里的时间）', spellcheck: false }) as HTMLInputElement;
    const bOut = h('div');
    const run = (inp: HTMLInputElement, box: HTMLElement) => {
      clear(box);
      const r = parseTime(inp.value);
      if (!r.ok) { if (r.error) box.append(h('div', { class: 'tl-st bad' }, `✕ ${r.error}`)); return; }
      const d = new Date(r.ms);
      const ms = r.ms % 1000 !== 0;
      box.append(kv([
        ['识别为', r.unit === 's' ? '秒' : r.unit === 'ms' ? '毫秒' : '日期时间'],
        ['北京时间', fmtDate(d, ms), () => fmtDate(d, ms)],
        ['UTC', fmtUtc(d, ms), () => fmtUtc(d, ms)],
        ['秒', String(Math.floor(r.ms / 1000)), () => String(Math.floor(r.ms / 1000))],
        ['毫秒', String(r.ms), () => String(r.ms)],
        ['距现在', relative(r.ms)],
      ]));
    };
    a.addEventListener('input', () => run(a, aOut));
    b.addEventListener('input', () => run(b, bOut));
    return h('div', { class: 'tl-tool narrow' },
      head('时间戳', '自动识别秒和毫秒；时间按本机时区（北京时间）显示', h('span', { class: 'd', style: { fontSize: '12px' } }, '现在 ', nowEl, ' '), copyBtn(() => nowEl.textContent ?? '')),
      h('div', { class: 'tl-lab' }, '时间戳 → 日期'), a, aOut,
      h('div', { class: 'tl-lab', style: { marginTop: '14px' } }, '日期 → 时间戳'), b, bOut);
  },

  subnet() {
    const input = h('input', { class: 'in mono', placeholder: '172.16.28.0/22 或 172.16.28.0 255.255.252.0', spellcheck: false }) as HTMLInputElement;
    const out = h('div');
    const ip = h('input', { class: 'in mono', placeholder: '比如 172.16.30.15', spellcheck: false }) as HTMLInputElement;
    const verdict = h('div', { class: 'tl-st' });
    let cur: ReturnType<typeof subnet> | null = null;
    const check = () => {
      clear(verdict);
      if (!cur?.ok || !ip.value.trim()) return;
      const r = inSubnet(cur.s, ip.value);
      verdict.className = `tl-st ${r ? 'ok' : r === false ? 'bad' : 'bad'}`;
      verdict.textContent = r === null ? '✕ IP 格式不对' : r ? `✓ 在 ${cur.s.network}/${cur.s.prefix} 里` : `✕ 不在 ${cur.s.network}/${cur.s.prefix} 里`;
    };
    const run = () => {
      clear(out);
      if (!input.value.trim()) { cur = null; check(); return; }
      cur = subnet(input.value);
      if (!cur.ok) { out.append(h('div', { class: 'tl-st bad' }, `✕ ${cur.error}`)); check(); return; }
      const s = cur.s;
      out.append(kv([
        ['网段', `${s.network} – ${s.broadcast}`],
        ['可用主机', `${s.firstHost} – ${s.lastHost}（${s.hosts.toLocaleString()} 个）`],
        ['掩码', `${s.mask}（/${s.prefix}）`, () => s.mask],
        ['反掩码', s.wildcard, () => s.wildcard],
        ['网络地址', s.network, () => s.network],
        ['广播地址', s.broadcast, () => s.broadcast],
      ]));
      check();
    };
    input.addEventListener('input', run);
    ip.addEventListener('input', check);
    return h('div', { class: 'tl-tool narrow' },
      head('子网计算', 'IPv4'), input, out,
      h('div', { class: 'tl-lab', style: { marginTop: '14px' } }, '这个 IP 在网段里吗'), ip, verdict);
  },
};

/** Set by main.ts so a tool can hand its output to another tool (e.g. Base64 -> JSON). */
let openTool: ((id: ToolId, text: string) => void) | undefined;
export function setToolOpener(f: (id: ToolId, text: string) => void) { openTool = f; }
export type { ToolId };
