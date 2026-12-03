import { h, clear, toast } from './util';

/** Small building blocks shared by the toolbox tools (toolsPanel.ts, toolsPanel2.ts). */
export const copy = async (text: string) => { await navigator.clipboard.writeText(text); toast('已复制'); };
export const copyBtn = (get: () => string, label = '复制') => h('span', { class: 'tl-cp', onclick: () => { const v = get(); if (v) copy(v); } }, label);
export const area = (ph: string, rows = 6) => h('textarea', { class: 'tl-in', placeholder: ph, rows, spellcheck: false }) as HTMLTextAreaElement;
export const seg = <T extends string>(opts: [T, string][], cur: () => T, set: (v: T) => void) => {
  const el = h('span', { class: 'tl-seg' });
  const paint = () => clear(el, opts.map(([v, l]) => h('span', { class: v === cur() ? 'on' : '', onclick: () => { set(v); paint(); } }, l)));
  paint();
  return el;
};
export const kv = (rows: [string, string | Node, (() => string)?][]) => h('div', { class: 'tl-kv' }, rows.map(([k, v, c]) => [h('span', { class: 'k' }, k), h('span', { class: 'v' }, v), c ? copyBtn(c) : h('span')]));
export const head = (title: string, sub: string, ...right: (Node | false | null)[]) => h('div', { class: 'tl-head' }, h('b', null, title), h('span', { class: 'd' }, sub), h('span', { class: 'grow' }), ...right);

/** Accept a dropped text file into a textarea (small files only). */
export function acceptDrop(t: HTMLTextAreaElement, after: () => void) {
  t.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  t.addEventListener('drop', async (e) => {
    e.preventDefault(); e.stopPropagation();
    const f = e.dataTransfer?.files?.[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) return toast('文件太大（最多 5 MB）', 'err');
    t.value = await f.text(); after();
  });
}

/**
 * Drop target for a whole element: hands back the dropped file's path (main process reads it,
 * so encodings and binary files like .der survive). Also returns a click-to-pick helper.
 */
export function fileDrop(el: HTMLElement, onPath: (p: string) => void) {
  el.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); el.classList.add('over'); });
  el.addEventListener('dragleave', () => el.classList.remove('over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation(); el.classList.remove('over');
    const f = e.dataTransfer?.files?.[0];
    if (f) onPath(sd().pathOf(f));
  });
}

/** The preload bridge (typed loosely, like the rest of the toolbox). */
export const sd = () => (window as any).sd;
