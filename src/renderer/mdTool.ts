import { Marked } from 'marked';
import DOMPurify from 'dompurify';
import { h, clear, toast, contextMenu, modal } from './util';
import { copy, seg, head, fileDrop, sd } from './toolKit';
import { tidy, summarize, tsvToTable, countText } from '../main/mdtidy';
import { guessEncoding } from '../main/tools2';

/**
 * Markdown (design/v31-markdown.html): edit + live preview, tidy, Excel paste, copy as rich text,
 * export .md / .html / PDF. The draft is kept in localStorage on this machine only.
 *
 * Safety: marked output always goes through DOMPurify (no scripts, iframes, event handlers, forms).
 * External images aren't loaded (the page CSP only allows local/data images; they show as a link
 * instead), and links open in the system browser, never inside the app.
 */
const DRAFT_KEY = 'sd.md.draft';
const SAMPLE = `# 部署说明

## 环境

| 环境 | 地址          | 说明 |
| ---- | ------------- | ---- |
| 生产 | 172.16.28.54  | 只读 |
| 测试 | 10.255.60.221 |      |

## 步骤

- [x] 备份数据库
- [ ] 上传安装包到 \`/opt/app\`
- [ ] 重启服务

\`\`\`bash
systemctl restart app
\`\`\`

> 注意：生产环境先在测试跑一遍。
`;

const md = new Marked({ gfm: true, breaks: false });
// Plain HTML only. `input` stays allowed just long enough for task-list checkboxes, which are
// swapped for glyphs right after (so no form controls ever reach the page).
const PURIFY = {
  USE_PROFILES: { html: true },
  FORBID_TAGS: ['style', 'iframe', 'object', 'embed', 'form', 'button', 'textarea', 'select', 'link', 'meta', 'base', 'svg', 'math'],
  FORBID_ATTR: ['style', 'srcset'],
};
/** Markdown -> sanitized HTML string. */
export function renderMd(src: string): string {
  const raw = md.parse(src, { async: false }) as string;
  const clean = DOMPurify.sanitize(raw, PURIFY) as string;
  // marked renders "- [x]" as <input type="checkbox" checked disabled>: turn those into glyphs,
  // drop any other <input>.
  return clean.replace(/<input\b[^>]*>/g, (m) => (!/type="checkbox"/.test(m) ? '' : /\bchecked\b/.test(m) ? '<span class="md-ck on">☑</span>' : '<span class="md-ck">☐</span>'));
}

/** Standalone HTML file: styles inlined, no scripts, opens with a double click. */
function standalone(title: string, body: string): string {
  const esc = title.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]!));
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc}</title><style>${EXPORT_CSS}</style></head><body><article class="md">${body}</article></body></html>`;
}
const EXPORT_CSS = `body{margin:0;background:#fff;color:#1f2328;font:15px/1.75 "Segoe UI","PingFang SC","Microsoft YaHei",sans-serif}
.md{max-width:860px;margin:0 auto;padding:32px 40px}
.md h1,.md h2,.md h3,.md h4{line-height:1.35;margin:1.4em 0 .6em;font-weight:650}.md h1{font-size:1.9em;border-bottom:1px solid #d0d7de;padding-bottom:.3em;margin-top:0}.md h2{font-size:1.45em;border-bottom:1px solid #eaeef2;padding-bottom:.25em}.md h3{font-size:1.2em}
.md p,.md ul,.md ol,.md blockquote,.md table,.md pre{margin:0 0 1em}.md ul,.md ol{padding-left:1.8em}.md li+li{margin-top:.2em}
.md code{font:.88em Consolas,"Cascadia Mono",monospace;background:#eff1f3;border-radius:4px;padding:.15em .4em}
.md pre{background:#f6f8fa;border:1px solid #d0d7de;border-radius:6px;padding:12px 16px;overflow:auto}.md pre code{background:none;padding:0;font-size:.85em;line-height:1.6}
.md blockquote{border-left:4px solid #d0d7de;color:#59636e;padding:0 1em}
.md table{border-collapse:collapse;display:block;overflow:auto}.md th,.md td{border:1px solid #d0d7de;padding:6px 13px}.md th{background:#f6f8fa;font-weight:600}.md tr:nth-child(2n) td{background:#f9fafb}
.md hr{border:0;border-top:1px solid #d0d7de;margin:1.6em 0}.md a{color:#0969da;text-decoration:none}.md img{max-width:100%}
.md .md-ck{display:inline-block;width:1.2em}.md li:has(>.md-ck){list-style:none;margin-left:-1.3em}
@media print{.md{padding:0}.md pre,.md table{break-inside:avoid}}`;

/**
 * Render Markdown into an element. Built inside an inert <template> (nothing loads there), external
 * images swapped for a note, then moved into the page: the browser never even tries to fetch them.
 * Also used by the 备忘录 page.
 */
export function paintMd(art: HTMLElement, src: string) {
  const tpl = document.createElement('template');
  tpl.innerHTML = renderMd(src); // sanitized by renderMd (DOMPurify)
  tpl.content.querySelectorAll('img').forEach((img) => {
    const s = img.getAttribute('src') ?? '';
    if (/^data:image\//.test(s)) return;
    img.replaceWith(h('span', { class: 'md-img', title: s, onclick: () => /^https?:/i.test(s) && window.open(s) }, `🖼 ${img.getAttribute('alt') || '图片'}（外部图片不在软件里加载，点这里在浏览器打开）`));
  });
  art.replaceChildren(tpl.content);
}
/** Links in rendered Markdown: system browser for http/https/mailto, in-page anchors scroll. */
export function mdLinks(art: HTMLElement) {
  art.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) { art.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView({ behavior: 'smooth' }); return; }
    if (/^(https?:|mailto:)/i.test(href)) window.open(href);
  });
}

export function mdTool(): HTMLElement {
  let view = 'split' as 'edit' | 'split' | 'preview';
  const ta = h('textarea', { class: 'tl-in md-ed', spellcheck: false, placeholder: '在这里写 Markdown，或者把 .md 文件拖进来' }) as HTMLTextAreaElement;
  ta.value = localStorage.getItem(DRAFT_KEY) ?? SAMPLE;
  const pv = h('div', { class: 'md-pv' });
  const art = h('article', { class: 'md' });
  pv.append(art);
  const stat = h('span', { class: 'd' });
  const banner = h('div');
  let fileName = '';
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const render = () => {
    paintMd(art, ta.value);
    const c = countText(ta.value);
    stat.textContent = `${c.chars.toLocaleString()} 字 · ${c.lines} 行${fileName ? ` · ${fileName}` : ''} · 草稿已自动保存在本机`;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => localStorage.setItem(DRAFT_KEY, ta.value), 400);
  };
  // Links: always the system browser (http/https/mailto only); in-page anchors scroll.
  art.addEventListener('click', (e) => {
    const a = (e.target as HTMLElement).closest('a');
    if (!a) return;
    e.preventDefault();
    const href = a.getAttribute('href') ?? '';
    if (href.startsWith('#')) { art.querySelector(`[id="${CSS.escape(decodeURIComponent(href.slice(1)))}"]`)?.scrollIntoView({ behavior: 'smooth' }); return; }
    if (/^(https?:|mailto:)/i.test(href)) window.open(href);
    // DOMPurify strips javascript: and similar, leaving no href: nothing to open, say so quietly.
    else toast(href ? `不支持打开这种链接：${href}` : '这个链接的地址不安全，已经去掉了', 'err');
  });
  // Scroll sync (proportional), editor -> preview and back, without feedback loops.
  let syncing = false;
  const sync = (from: HTMLElement, to: HTMLElement) => () => {
    if (syncing || view !== 'split') return;
    syncing = true;
    const r = from.scrollTop / Math.max(1, from.scrollHeight - from.clientHeight);
    to.scrollTop = r * (to.scrollHeight - to.clientHeight);
    requestAnimationFrame(() => (syncing = false));
  };
  ta.addEventListener('scroll', sync(ta, pv));
  pv.addEventListener('scroll', sync(pv, ta));
  ta.addEventListener('input', render);

  // Edit helpers: insert text, keep the editor's undo history (execCommand insertText).
  const insert = (text: string, selectFrom?: number, selectTo?: number) => {
    ta.focus();
    const start = ta.selectionStart;
    document.execCommand('insertText', false, text);
    if (selectFrom !== undefined) ta.setSelectionRange(start + selectFrom, start + (selectTo ?? selectFrom));
  };
  const wrap = (l: string, r: string, ph: string) => {
    const s = ta.value.slice(ta.selectionStart, ta.selectionEnd) || ph;
    insert(`${l}${s}${r}`, l.length, l.length + s.length);
  };
  const linePrefix = (p: string) => {
    ta.focus();
    const v = ta.value;
    const a = v.lastIndexOf('\n', ta.selectionStart - 1) + 1;
    let b = v.indexOf('\n', ta.selectionEnd); if (b < 0) b = v.length;
    const block = v.slice(a, b).split('\n').map((l) => (l.startsWith(p) ? l : p + l)).join('\n');
    ta.setSelectionRange(a, b);
    document.execCommand('insertText', false, block);
  };
  const atLineStart = () => ta.selectionStart === 0 || ta.value[ta.selectionStart - 1] === '\n';
  const block = (t: string, sel?: [number, number]) => { const pre = atLineStart() ? '' : '\n'; insert(`${pre}${t}`, sel && sel[0] + pre.length, sel && sel[1] + pre.length); };
  const tools: [string, string, () => void][] = [
    ['B', '粗体', () => wrap('**', '**', '粗体')],
    ['I', '斜体', () => wrap('*', '*', '斜体')],
    ['H', '标题', () => linePrefix('## ')],
    ['• 列表', '列表', () => linePrefix('- ')],
    ['☑ 清单', '任务清单', () => linePrefix('- [ ] ')],
    ['⊞ 表格', '插入表格', () => block('| 列 1 | 列 2 | 列 3 |\n| ---- | ---- | ---- |\n|      |      |      |\n', [2, 5])],
    ['</> 代码', '代码块', () => block('```bash\n\n```\n', [8, 8])],
    ['🔗 链接', '链接', () => wrap('[', '](https://)', '文字')],
  ];
  // Ctrl+B / Ctrl+I like any editor; Tab inserts two spaces instead of leaving the editor.
  ta.addEventListener('keydown', (e) => {
    if (e.ctrlKey && !e.shiftKey && (e.key === 'b' || e.key === 'i')) { e.preventDefault(); tools[e.key === 'b' ? 0 : 1][2](); }
    if (e.key === 'Tab' && !e.ctrlKey) { e.preventDefault(); insert('  '); }
  });

  // Excel / WPS paste -> Markdown table (undoable via the banner).
  ta.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text/plain') ?? '';
    const t = tsvToTable(text);
    if (!t) return;
    e.preventDefault();
    const at = ta.selectionStart;
    const pre = atLineStart() ? '' : '\n';
    insert(`${pre}${t.md}\n`);
    clear(banner, h('div', { class: 'tl-warn' }, `📋 粘贴的是表格（${t.rows} 行 × ${t.cols} 列），已经转成 Markdown 表格。 `,
      h('span', { class: 'tl-cp', onclick: () => {
        ta.setSelectionRange(at, at + pre.length + t.md.length + 1);
        document.execCommand('insertText', false, text);
        clear(banner); render();
      } }, '撤销，按原样粘贴'),
      h('span', { class: 'tl-cp', style: { marginLeft: '12px' }, onclick: () => clear(banner) }, '知道了')));
    setTimeout(() => clear(banner), 15000);
  });

  // Tidy: show a before / after, apply on confirm.
  const tidyPanel = h('div');
  const doTidy = () => {
    const r = tidy(ta.value);
    if (!r.changes.length) { toast('格式已经很整齐了，没有需要改的', 'ok'); return; }
    const sum = summarize(r.changes);
    clear(tidyPanel, h('div', { class: 'md-tidy' },
      h('div', { class: 'tl-bar' }, h('b', null, '整理格式'), h('span', { class: 'd' }, `会做这些改动（共 ${r.changes.length} 处）：`), h('span', { class: 'grow' }),
        h('button', { class: 'btn', onclick: () => clear(tidyPanel) }, '取消'),
        h('button', { class: 'btn pri', onclick: () => {
          ta.focus(); ta.select();
          document.execCommand('insertText', false, r.text); // Ctrl+Z restores the original
          clear(tidyPanel); render(); toast('已整理（Ctrl+Z 可以撤销）', 'ok');
        } }, '应用')),
      h('div', { class: 'tl-two' },
        h('div', null, h('div', { class: 'tl-lab' }, '整理前'), h('pre', { class: 'tl-code tl-mini md-cmp' }, ta.value)),
        h('div', null, h('div', { class: 'tl-lab' }, '整理后'), h('pre', { class: 'tl-code tl-mini md-cmp' }, r.text))),
      h('div', { class: 'tl-info' }, sum.map((s) => `✓ ${s}`).join('　'))));
  };

  // Open / drop a file.
  const openFile = async (p: string | null) => {
    if (!p) return;
    try {
      const f = await sd().tools.readFile(p, 5);
      ta.value = guessEncoding(f.bytes).text.replace(/^﻿/, '');
      fileName = f.name; clear(tidyPanel); render(); ta.scrollTop = 0;
    } catch (e: any) { toast(String(e.message ?? e).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''), 'err'); }
  };
  fileDrop(ta, openFile);
  fileDrop(pv, openFile);

  const baseName = () => (fileName.replace(/\.(md|markdown|txt)$/i, '') || (/^#\s+(.+)$/m.exec(ta.value)?.[1].trim() ?? 'document')).replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  const title = () => /^#\s+(.+)$/m.exec(ta.value)?.[1].trim() ?? baseName();
  const saved = (p: string | null) => p && toast(`已保存到 ${p}`, 'ok');
  const copyRich = async () => {
    const html = standalone(title(), renderMd(ta.value));
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/html': new Blob([html], { type: 'text/html' }), 'text/plain': new Blob([ta.value], { type: 'text/plain' }) })]);
      toast('已复制为富文本，可以直接粘进飞书、Word、邮件', 'ok');
    } catch (e: any) { toast(`复制失败：${e.message}`, 'err'); }
  };
  const exportMenu = (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.right - 240, r.bottom + 4, [
      { label: '导出 .md 文件', act: async () => saved(await sd().tools.saveText(`${baseName()}.md`, ta.value, 'utf-8')) },
      { label: '导出 .html（单文件，双击能看）', act: async () => saved(await sd().tools.saveText(`${baseName()}.html`, standalone(title(), renderMd(ta.value)), 'utf-8')) },
      { label: '导出 PDF', act: async () => { try { saved(await sd().tools.htmlToPdf(`${baseName()}.pdf`, standalone(title(), renderMd(ta.value)))); } catch (er: any) { toast(`导出失败：${er.message}`, 'err'); } } },
      '-',
      { label: '复制 Markdown 原文', act: () => copy(ta.value) },
      { label: '复制 HTML 源码', act: () => copy(renderMd(ta.value)) },
    ]);
  };

  const panes = h('div', { class: 'md-panes split' }, ta, pv);
  const setView = (v: typeof view) => { view = v; panes.className = `md-panes ${v}`; };
  render();
  return h('div', { class: 'tl-tool md-tool' },
    head('Markdown', '编辑 · 预览 · 整理格式 · 导出'),
    h('div', { class: 'tl-bar' },
      seg<typeof view>([['edit', '只看编辑'], ['split', '左右分栏'], ['preview', '只看预览']], () => view, setView),
      h('span', { class: 'tl-seg md-fmt' }, tools.map(([l, t, f]) => h('span', { title: t, onmousedown: (e: Event) => e.preventDefault(), onclick: f }, l))),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn', onclick: async () => openFile(await sd().tools.pickFile('打开 Markdown 文件', ['md', 'markdown', 'txt'])) }, '拖入 / 打开 .md'),
      h('button', { class: 'btn', title: '新建一个空文档（当前草稿会被清空）', onclick: async () => {
        if (ta.value.trim()) {
          const go = await modal('新建文档', h('div', null, '当前内容会被清空（没导出的话就没了）。确定新建吗？'), [{ label: '取消' }, { label: '清空并新建', kind: 'dan', value: true }], 380);
          if (!go) return;
        }
        ta.value = ''; fileName = ''; clear(tidyPanel); render(); ta.focus();
      } }, '新建'),
      h('button', { class: 'btn', onclick: doTidy }, '✨ 整理格式'),
      h('button', { class: 'btn', onclick: copyRich }, '复制为富文本'),
      h('button', { class: 'btn pri', onclick: exportMenu }, '导出 ▾')),
    banner, tidyPanel, panes, h('div', { class: 'tl-bar' }, stat));
}
