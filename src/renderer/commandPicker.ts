import { h, clear, modal } from './util';
import { S, Cmd } from './state';

const VAR = /\$\{([a-zA-Z_]\w*)\}/g;
export const vars = (b: string) => [...new Set([...b.matchAll(VAR)].map((m) => m[1]))];
export const fill = (b: string, v: Record<string, string>) => b.replace(VAR, (m, n: string) => v[n] ?? m);

export function renderBody(body: string) {
  const out: (Node | string)[] = [];
  let last = 0;
  for (const m of body.matchAll(VAR)) {
    out.push(body.slice(last, m.index));
    out.push(h('span', { class: 'v' }, m[0]));
    last = m.index! + m[0].length;
  }
  out.push(body.slice(last));
  return h('code', null, out);
}

/**
 * Fill variables for a command; resolves with final text or undefined.
 * `ctx` pre-fills variables known from where the user is (selected key, current
 * directory, ...). If every variable is covered, no dialog is shown.
 */
export async function fillVars(cmd: Cmd, ctx: Record<string, string> = {}): Promise<string | undefined> {
  const names = vars(cmd.body);
  if (!names.length) return cmd.body;
  const values: Record<string, string> = {};
  for (const n of names) if (ctx[n]) values[n] = ctx[n];
  if (names.every((n) => values[n])) return fill(cmd.body, values);
  const preview = h('pre', { class: 'mono cmd-preview', style: { background: 'var(--bg-term)', padding: '8px', borderRadius: '5px', whiteSpace: 'pre-wrap', marginTop: '10px' } });
  const upd = () => (preview.textContent = fill(cmd.body, values));
  const form = h('div', null,
    names.map((n) => h('div', { class: 'row' }, h('label', { class: 'mono' }, n), h('input', { class: 'in mono', value: values[n] ?? '', oninput: (e: any) => { values[n] = e.target.value; upd(); } }))),
    preview);
  upd();
  return modal<string>(cmd.title, form, [
    { label: '取消' },
    { label: '填入', kind: 'pri', act: () => {
      const miss = names.filter((n) => !values[n]);
      if (miss.length) throw new Error(`请填写：${miss.join('、')}`);
      return fill(cmd.body, values);
    } },
  ], 560);
}

/** Pick a command from given categories, fill vars, resolve with text. */
export async function pickCommand(categories: string[], ctx: Record<string, string> = {}): Promise<string | undefined> {
  let q = '';
  const list = h('div', { style: { maxHeight: '55vh', overflow: 'auto' } });
  let picked: Cmd | undefined;
  let close: (() => void) | undefined;
  const draw = () => {
    const items = S.data.commands
      .filter((c) => categories.includes(c.category))
      .filter((c) => !q || (c.title + c.body).toLowerCase().includes(q.toLowerCase()))
      .sort((a, b) => Number(b.favorite) - Number(a.favorite));
    clear(list, items.length ? items.map((c) => h('div', { class: 'cmd-card', style: { cursor: 'pointer' }, onclick: () => { picked = c; close?.(); } },
      h('div', { class: 't' }, c.favorite ? '★ ' : '', c.title), renderBody(c.body))) : h('div', { class: 'd' }, '没有匹配的命令'));
  };
  draw();
  const search = h('input', { class: 'in', placeholder: '搜索命令…', oninput: (e: any) => { q = e.target.value; draw(); } });
  const p = modal('命令库', h('div', null, search, h('div', { style: { height: '10px' } }), list), [{ label: '关闭' }], 640);
  close = () => (document.querySelector('.mask .dlg-head .x') as HTMLElement)?.click();
  await p;
  return picked ? fillVars(picked, ctx) : undefined;
}
