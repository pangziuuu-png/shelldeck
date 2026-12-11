import { h, clear, call, toast, confirmDelete, fmtTime, contextMenu } from './util';
import { S } from './state';
import { icon } from './icons';
import { paintMd, mdLinks } from './mdTool';

/**
 * 备忘录 (user request 2026-12-11): personal notes kept in the encrypted vault.
 *   问题记录 (issue): 未解决 / 已解决
 *   解决方案 (solution): reusable fixes
 * Left: kind/status filter, search, tags, list. Right: the note (view, or edit with live preview).
 * Optional link to a project / environment / connection.
 */
type Kind = 'issue' | 'solution';
interface Note {
  id: string; kind: Kind; title: string; body: string; tags: string[]; status?: 'open' | 'solved';
  projectId?: string; envId?: string; connId?: string; pinned?: boolean; createdAt: number; updatedAt: number; solvedAt?: number;
}
type Draft = Partial<Note> & { kind: Kind };
interface ListR { notes: Note[]; tags: { tag: string; n: number }[]; total: number; open: number; solved: number; solution: number }

const KIND_LABEL: Record<Kind, string> = { issue: '问题记录', solution: '解决方案' };
const TEMPLATE: Record<Kind, string> = {
  issue: '## 现象\n\n\n## 原因\n\n\n## 处理\n\n',
  solution: '## 适用场景\n\n\n## 步骤\n\n1. \n\n## 注意\n\n',
};

/** Set by openNotes() so other pages (terminal 「记到备忘录」) can open the page on a draft. */
let pendingDraft: Draft | null = null;
/** Called after a save / delete so the rail badge (unsolved count) follows. Set by main.ts. */
let onNotesChanged: () => void = () => undefined;
export function setNotesChanged(f: () => void) { onNotesChanged = f; }
let live: { root: HTMLElement; open: (d: Draft) => void } | null = null;
/** Returns true when an open page took the draft; otherwise it waits for the page to be built. */
export function openNoteDraft(d: Draft): boolean {
  if (live?.root.isConnected) { live.open(d); return true; }
  pendingDraft = d;
  return false;
}

export function notesPanel(): HTMLElement {
  let filter: 'all' | 'open' | 'solved' | 'solution' = 'all';
  let q = '';
  let tag = '';
  let data: ListR = { notes: [], tags: [], total: 0, open: 0, solved: 0, solution: 0 };
  let sel: string | null = null;
  let editing: Draft | null = null;

  const left = h('div', { class: 'nt-left' });
  const right = h('div', { class: 'nt-right' });
  const listEl = h('div', { class: 'nt-list' });
  const tagsEl = h('div', { class: 'nt-tags' });
  const segEl = h('div', { class: 'seg nt-seg' });
  const search = h('input', { class: 'in nt-q', placeholder: '搜标题、内容、标签', spellcheck: false,
    oninput: () => { q = search.value; load(); } }) as HTMLInputElement;

  const where = (n: Partial<Note>) => {
    const p = n.projectId && S.data.projects.find((x) => x.id === n.projectId);
    const e = n.envId && S.data.envs.find((x) => x.id === n.envId);
    const c = n.connId && S.data.connections.find((x) => x.id === n.connId);
    return [p && p.name, e && e.name, c && c.name].filter(Boolean).join(' / ');
  };

  async function load() {
    const f = filter === 'open' ? { kind: 'issue', status: 'open' } : filter === 'solved' ? { kind: 'issue', status: 'solved' } : filter === 'solution' ? { kind: 'solution' } : {};
    try { data = await call<ListR>('notesList', { ...f, q, tag: tag || undefined }); } catch (e: any) { toast(e.message, 'err'); return; }
    if (sel && !editing && !data.notes.some((n) => n.id === sel)) sel = data.notes[0]?.id ?? null;
    if (!sel && !editing) sel = data.notes[0]?.id ?? null;
    drawLeft();
    if (!editing) drawRight();
  }

  function drawLeft() {
    // Every filter shows its count, so the four look alike (user feedback 2026-12-11).
    clear(segEl, ([['all', '全部', data.total], ['open', '未解决', data.open], ['solved', '已解决', data.solved], ['solution', '解决方案', data.solution]] as const).map(([k, l, n]) =>
      h('button', { type: 'button', 'aria-pressed': String(filter === k), onclick: () => { filter = k; load(); } }, l, h('small', null, String(n ?? 0)))));
    clear(tagsEl, data.tags.slice(0, 30).map((t) => h('button', { type: 'button', class: `nt-tag ${tag === t.tag ? 'on' : ''}`, onclick: () => { tag = tag === t.tag ? '' : t.tag; load(); } }, `#${t.tag}`, h('small', null, String(t.n)))));
    clear(listEl, data.notes.length ? data.notes.map((n) => h('div', {
      class: `nt-it ${n.id === sel ? 'on' : ''}`, 'data-note': n.id,
      onclick: () => { if (editing && !confirmLeave()) return; editing = null; sel = n.id; drawLeft(); drawRight(); },
    },
      h('div', { class: 'nt-it-t' },
        n.kind === 'issue' ? h('span', { class: `nt-st ${n.status}` }, n.status === 'solved' ? '已解决' : '未解决') : h('span', { class: 'nt-st sol' }, '方案'),
        n.pinned && h('span', { class: 'nt-pin', title: '已置顶' }, '📌'),
        h('b', null, n.title)),
      h('div', { class: 'nt-it-m' },
        h('span', null, fmtTime(n.updatedAt)),
        where(n) && h('span', { class: 'nt-where' }, where(n)),
        n.tags.slice(0, 3).map((t) => h('span', { class: 'nt-t' }, `#${t}`)))))
      : h('div', { class: 'nt-empty d' }, q || tag || filter !== 'all' ? '没有匹配的备忘' : '还没有备忘。点「＋ 新建」记一条问题或解决方案'));
  }

  const confirmLeave = () => !editing || !dirty() || window.confirm('这条备忘还没保存，确定放弃修改？');
  let baseline = '';
  const snap = (d: Draft) => JSON.stringify([d.kind, d.title ?? '', d.body ?? '', (d.tags ?? []).join(','), d.status, d.projectId, d.envId, d.connId]);
  const dirty = () => !!editing && snap(editing) !== baseline;

  function drawRight() {
    if (editing) return drawEditor(editing);
    const n = data.notes.find((x) => x.id === sel);
    if (!n) {
      clear(right, h('div', { class: 'nt-none' }, h('b', null, '备忘录'), h('div', { class: 'd' }, '记录现场遇到的问题和处理办法，只保存在这台电脑上（和连接密码一样加密）。'),
        h('div', { class: 'nt-none-b' }, h('button', { class: 'btn pri', onclick: () => startEdit({ kind: 'issue' }) }, '＋ 记一个问题'), h('button', { class: 'btn', onclick: () => startEdit({ kind: 'solution' }) }, '＋ 写一个解决方案'))));
      return;
    }
    const art = h('article', { class: 'md nt-md' });
    mdLinks(art);
    paintMd(art, n.body || '_（没有内容）_');
    const toggle = n.kind === 'issue' && h('button', { class: `btn sm ${n.status === 'open' ? 'pri' : ''}`, onclick: () => save({ ...n, status: n.status === 'open' ? 'solved' : 'open' }, `已标记为${n.status === 'open' ? '已解决' : '未解决'}`) },
      n.status === 'open' ? '✓ 标记已解决' : '↺ 重新打开');
    clear(right,
      h('div', { class: 'nt-head' },
        h('div', { class: 'nt-ht' },
          n.kind === 'issue' ? h('span', { class: `nt-st ${n.status}` }, n.status === 'solved' ? '已解决' : '未解决') : h('span', { class: 'nt-st sol' }, '解决方案'),
          h('h2', null, n.title)),
        h('div', { class: 'nt-meta d' },
          h('span', null, `创建 ${fmtTime(n.createdAt)}`), h('span', null, `修改 ${fmtTime(n.updatedAt)}`),
          n.solvedAt && h('span', null, `解决 ${fmtTime(n.solvedAt)}`),
          where(n) && h('span', { class: 'nt-where' }, icon('link'), where(n)),
          n.tags.map((t) => h('span', { class: 'nt-t', onclick: () => { tag = t; load(); } }, `#${t}`))),
        h('div', { class: 'nt-acts' }, toggle,
          h('button', { class: 'btn sm', onclick: () => startEdit({ ...n }) }, icon('edit'), '编辑'),
          h('button', { class: 'btn sm', title: n.pinned ? '取消置顶' : '置顶，一直排在最前面', onclick: () => save({ ...n, pinned: !n.pinned }, n.pinned ? '已取消置顶' : '已置顶') }, n.pinned ? '取消置顶' : '置顶'),
          h('button', { class: 'btn sm', title: '复制 Markdown 原文', onclick: () => navigator.clipboard.writeText(`# ${n.title}\n\n${n.body}`).then(() => toast('已复制', 'ok')) }, icon('copy'), '复制'),
          h('button', { class: 'btn sm dan nt-del', onclick: async () => {
            if (!(await confirmDelete('删除备忘', `确定删除「${n.title}」？删除后找不回来。`, [['类型', KIND_LABEL[n.kind]], ['修改时间', fmtTime(n.updatedAt)]]))) return;
            try { await call('noteDelete', n.id); toast('已删除', 'ok'); onNotesChanged(); sel = null; load(); } catch (e: any) { toast(e.message, 'err'); }
          } }, icon('trash'), '删除'))),
      h('div', { class: 'nt-view' }, art));
  }

  function startEdit(d: Draft) {
    if (editing && !confirmLeave()) return;
    editing = { tags: [], title: '', ...d, body: d.body ?? (d.id ? '' : TEMPLATE[d.kind]), status: d.kind === 'issue' ? d.status ?? 'open' : undefined };
    baseline = snap(editing);
    drawLeft();
    drawEditor(editing);
  }

  function drawEditor(d: Draft) {
    const title = h('input', { class: 'in nt-title', placeholder: d.kind === 'issue' ? '问题标题，比如：ES 集群 yellow，分片未分配' : '方案标题，比如：k3s 离线安装', value: d.title ?? '', maxlength: 200,
      oninput: () => { d.title = title.value; } }) as HTMLInputElement;
    const tags = h('input', { class: 'in nt-tagin', placeholder: '标签，空格或逗号分开，如 es k3s', value: (d.tags ?? []).join(' '),
      oninput: () => { d.tags = tags.value.split(/[\s,，]+/).filter(Boolean); } }) as HTMLInputElement;
    const ta = h('textarea', { class: 'in mono nt-ta', spellcheck: false, value: d.body ?? '', placeholder: '支持 Markdown：## 标题、- 列表、```代码块```' }) as HTMLTextAreaElement;
    const pv = h('article', { class: 'md nt-md' });
    mdLinks(pv);
    let t: ReturnType<typeof setTimeout> | undefined;
    const render = () => paintMd(pv, ta.value || '_预览_');
    ta.addEventListener('input', () => { d.body = ta.value; clearTimeout(t); t = setTimeout(render, 150); });
    // Tab inserts two spaces instead of leaving the box (code blocks).
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end'); ta.dispatchEvent(new Event('input')); }
      if (e.key === 's' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); doSave(); }
      if (e.key === 'Escape') cancel();
    });
    render();
    const kindSeg = h('div', { class: 'seg' }, (['issue', 'solution'] as Kind[]).map((k) => h('button', { type: 'button', 'aria-pressed': String(d.kind === k),
      onclick: () => { if (d.kind === k) return; const wasTpl = (d.body ?? '') === TEMPLATE[d.kind]; d.kind = k; d.status = k === 'issue' ? d.status ?? 'open' : undefined; if (wasTpl) d.body = TEMPLATE[k]; drawEditor(d); } }, KIND_LABEL[k])));
    const status = d.kind === 'issue' && h('div', { class: 'seg' }, ([['open', '未解决'], ['solved', '已解决']] as const).map(([k, l]) =>
      h('button', { type: 'button', 'aria-pressed': String(d.status === k), onclick: () => { d.status = k; drawEditor(d); } }, l)));
    // Link: project -> environment -> connection, each optional.
    const proj = h('select', { class: 'in', onchange: () => { d.projectId = proj.value || undefined; d.envId = undefined; d.connId = undefined; drawEditor(d); } },
      h('option', { value: '' }, '不关联项目（通用）'), S.data.projects.map((p) => h('option', { value: p.id, selected: p.id === d.projectId || undefined }, p.name))) as HTMLSelectElement;
    const envs = S.data.envs.filter((e) => e.projectId === d.projectId);
    const env = h('select', { class: 'in', disabled: !d.projectId || undefined, onchange: () => { d.envId = env.value || undefined; d.connId = undefined; drawEditor(d); } },
      h('option', { value: '' }, '全部环境'), envs.map((e) => h('option', { value: e.id, selected: e.id === d.envId || undefined }, e.name))) as HTMLSelectElement;
    const conns = S.data.connections.filter((c) => (d.envId ? c.envId === d.envId : envs.some((e) => e.id === c.envId)));
    const conn = h('select', { class: 'in', disabled: !d.projectId || undefined, onchange: () => { d.connId = conn.value || undefined; } },
      h('option', { value: '' }, '不指定连接'), conns.map((c) => h('option', { value: c.id, selected: c.id === d.connId || undefined }, c.name))) as HTMLSelectElement;
    const saveBtn = h('button', { class: 'btn pri', title: 'Ctrl+S', onclick: () => doSave() }, '保存');
    async function doSave() {
      d.title = title.value; d.body = ta.value; d.tags = tags.value.split(/[\s,，]+/).filter(Boolean);
      const ok = await save(d, d.id ? '已保存' : '已新建');
      if (ok) { editing = null; sel = ok.id; load(); }
    }
    function cancel() { if (!confirmLeave()) return; editing = null; drawLeft(); drawRight(); }
    clear(right,
      h('div', { class: 'nt-ed' },
        h('div', { class: 'nt-ebar' }, kindSeg, status, h('span', { class: 'grow' }), h('span', { class: 'd nt-hint' }, 'Ctrl+S 保存 · Esc 取消'),
          h('button', { class: 'btn', onclick: cancel }, '取消'), saveBtn),
        title,
        h('div', { class: 'nt-erow' }, tags, proj, env, conn),
        h('div', { class: 'nt-split' }, ta, h('div', { class: 'nt-pv' }, pv))));
    setTimeout(() => (d.title ? ta : title).focus(), 0);
  }

  async function save(d: Partial<Note>, msg: string): Promise<Note | null> {
    try {
      const n = await call<Note>('noteSave', { id: d.id, kind: d.kind, title: d.title, body: d.body, tags: d.tags, status: d.status, projectId: d.projectId ?? '', envId: d.envId ?? '', connId: d.connId ?? '', pinned: d.pinned });
      toast(msg, 'ok');
      onNotesChanged();
      if (!editing) { sel = n.id; load(); }
      return n;
    } catch (e: any) { toast(e.message, 'err'); return null; }
  }

  const newBtn = h('button', { class: 'btn pri sm nt-new', onclick: (e: MouseEvent) => {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    contextMenu(r.left, r.bottom + 4, [
      { label: '问题记录（未解决 / 已解决）', act: () => startEdit({ kind: 'issue' }) },
      { label: '解决方案', act: () => startEdit({ kind: 'solution' }) }]);
  } }, '＋ 新建');

  clear(left,
    h('div', { class: 'nt-lh' }, h('b', null, '备忘录'), h('span', { class: 'grow' }), newBtn),
    h('div', { class: 'searchbox nt-sb' }, icon('search'), search),
    segEl, tagsEl, listEl);
  const root = h('div', { class: 'panel nt' }, left, right);
  live = { root, open: (d) => startEdit(d) };
  // Coming back to the page reloads the list (a note being edited is kept).
  (root as any).refresh = () => load();
  load().then(() => { if (pendingDraft) { const d = pendingDraft; pendingDraft = null; startEdit(d); } });
  return root;
}
