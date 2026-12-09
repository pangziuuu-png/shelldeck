import { h, clear, modal } from './util';
import { S, Cmd } from './state';
import { tabsFor, categoryLabel, groupOf, groupsIn, matches } from '../main/cmdgroups';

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

/** Last-used command ids (most recent first), per machine. */
const RECENT_KEY = 'sd.cmd.recent';
const recentIds = (): string[] => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); } catch { return []; } };
function remember(id: string) {
  const r = [id, ...recentIds().filter((x) => x !== id)].slice(0, 20);
  localStorage.setItem(RECENT_KEY, JSON.stringify(r));
}

/**
 * Pick a command from given categories, fill vars, resolve with text.
 * Tabs (user request 2026-12-09): ★ 收藏 · 最近 · one per category; inside a category, chips for its
 * groups (平台 / Java / Compose / 镜像 …). Search covers every category. ↑↓ choose, Enter insert, Tab
 * next tab. The tab and group used last are remembered per caller (`key`).
 */
export async function pickCommand(categories: string[], ctx: Record<string, string> = {}, key = categories.join(',')): Promise<string | undefined> {
  const all = () => S.data.commands.filter((c) => categories.includes(c.category));
  const cats = tabsFor([...new Set(all().map((c) => c.category))]);
  type Tab = 'fav' | 'recent' | string;
  const stateKey = `sd.cmd.tab.${key}`;
  const saved = (() => { try { return JSON.parse(localStorage.getItem(stateKey) ?? '{}'); } catch { return {}; } })() as { tab?: Tab; group?: string };
  const hasFav = () => all().some((c) => c.favorite);
  const hasRecent = () => recentIds().some((id) => all().some((c) => c.id === id));
  let tab: Tab = saved.tab && (saved.tab === 'fav' ? hasFav() : saved.tab === 'recent' ? hasRecent() : cats.includes(saved.tab)) ? saved.tab : hasFav() ? 'fav' : cats[0] ?? 'fav';
  let group = saved.group ?? '';
  let q = '';
  let cursor = 0;
  let picked: Cmd | undefined;
  let close: (() => void) | undefined;
  const persist = () => localStorage.setItem(stateKey, JSON.stringify({ tab, group }));

  const tabsEl = h('div', { class: 'cp-tabs', role: 'tablist' });
  const groupsEl = h('div', { class: 'cp-groups' });
  const list = h('div', { class: 'cp-list', role: 'listbox' });
  const countEl = h('span', { class: 'cp-count d' });

  const shown = (): Cmd[] => {
    if (q.trim()) return all().filter((c) => matches(c, q)).sort((a, b) => Number(b.favorite) - Number(a.favorite));
    if (tab === 'fav') return all().filter((c) => c.favorite);
    if (tab === 'recent') { const r = recentIds(); return r.map((id) => all().find((c) => c.id === id)).filter(Boolean) as Cmd[]; }
    const inCat = all().filter((c) => c.category === tab);
    const inGroup = group ? inCat.filter((c) => groupOf(c).group === group) : inCat;
    return inGroup.sort((a, b) => Number(b.favorite) - Number(a.favorite));
  };

  const drawTabs = () => {
    const t = (id: Tab, label: string, n: number) => h('button', { type: 'button', role: 'tab', class: 'cp-tab', 'aria-selected': String(!q.trim() && tab === id),
      onclick: () => { tab = id; group = ''; q = ''; search.value = ''; cursor = 0; persist(); draw(); search.focus(); } }, label, n ? h('small', null, String(n)) : null);
    clear(tabsEl,
      hasFav() && t('fav', '★ 收藏', all().filter((c) => c.favorite).length),
      hasRecent() && t('recent', '最近用过', recentIds().filter((id) => all().some((c) => c.id === id)).length),
      cats.map((c) => t(c, categoryLabel(c), all().filter((x) => x.category === c).length)));
  };

  const drawGroups = () => {
    if (q.trim() || tab === 'fav' || tab === 'recent') return clear(groupsEl);
    const gs = groupsIn(all().filter((c) => c.category === tab));
    // A single group (or none) isn't worth a chip row.
    if (gs.length < 2) { group = ''; return clear(groupsEl); }
    if (group && !gs.some((g) => g.name === group)) group = '';
    const chip = (name: string, label: string, n: number) => h('button', { type: 'button', class: `cp-chip ${group === name ? 'on' : ''}`, onclick: () => { group = name; cursor = 0; persist(); draw(); search.focus(); } }, label, h('small', null, String(n)));
    clear(groupsEl, chip('', '全部', gs.reduce((a, g) => a + g.n, 0)), gs.map((g) => chip(g.name, g.name, g.n)));
  };

  const drawList = () => {
    const items = shown();
    if (cursor >= items.length) cursor = Math.max(0, items.length - 1);
    countEl.textContent = q.trim() ? `搜到 ${items.length} 条` : '';
    clear(list, items.length
      ? items.map((c, i) => {
          const g = groupOf(c);
          const card = h('div', { class: `cp-item ${i === cursor ? 'on' : ''}`, role: 'option', 'aria-selected': String(i === cursor), title: c.body,
            onclick: () => { picked = c; close?.(); }, onmousemove: () => { if (cursor !== i) { cursor = i; mark(); } } },
            h('div', { class: 't' },
              c.favorite && h('span', { class: 'star' }, '★'),
              h('span', { class: 'nm' }, g.shortTitle),
              // Where it came from, when the list mixes categories / groups.
              (q.trim() || tab === 'fav' || tab === 'recent') ? h('span', { class: 'cat' }, categoryLabel(c.category)) : !group && g.group !== '其他' && h('span', { class: 'grp' }, g.group)),
            h('div', { class: 'b' }, renderBody(c.body)));
          return card;
        })
      : h('div', { class: 'cp-empty d' }, q.trim() ? `没有找到「${q.trim()}」` : tab === 'fav' ? '还没有收藏的命令（在左侧「命令库」里点 ★）' : '这里没有命令'));
  };
  const mark = () => { [...list.children].forEach((el, i) => { el.classList.toggle('on', i === cursor); el.setAttribute('aria-selected', String(i === cursor)); }); (list.children[cursor] as HTMLElement | undefined)?.scrollIntoView({ block: 'nearest' }); };
  const draw = () => { drawTabs(); drawGroups(); drawList(); };

  const search = h('input', { class: 'in cp-search', placeholder: '搜索全部命令：名称或命令内容，空格分隔多个词', spellcheck: false,
    oninput: (e: any) => { q = e.target.value; cursor = 0; draw(); },
    onkeydown: (e: KeyboardEvent) => {
      const items = shown();
      // Grid is 2 columns wide: ↑↓ move a row, ←→ a cell (←→ only when the box is empty, else they move the caret).
      const cols = list.clientWidth > 700 ? 2 : 1;
      if (e.key === 'ArrowDown') { e.preventDefault(); cursor = Math.min(items.length - 1, cursor + cols); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); cursor = Math.max(0, cursor - cols); mark(); }
      else if (e.key === 'ArrowRight' && !search.value) { e.preventDefault(); cursor = Math.min(items.length - 1, cursor + 1); mark(); }
      else if (e.key === 'ArrowLeft' && !search.value) { e.preventDefault(); cursor = Math.max(0, cursor - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); const c = items[cursor]; if (c) { picked = c; close?.(); } }
      else if (e.key === 'Tab' && !q.trim()) {
        e.preventDefault();
        const ids: Tab[] = [...(hasFav() ? ['fav'] : []), ...(hasRecent() ? ['recent'] : []), ...cats];
        const i = ids.indexOf(tab);
        tab = ids[(i + (e.shiftKey ? ids.length - 1 : 1)) % ids.length]; group = ''; cursor = 0; persist(); draw();
      }
    } }) as HTMLInputElement;

  draw();
  const p = modal('命令库', h('div', { class: 'cp' },
    h('div', { class: 'cp-top' }, search, countEl),
    tabsEl, groupsEl, list,
    h('div', { class: 'cp-foot d' }, '↑↓ 选择 · Enter 填入 · Tab 切换分类 · 在左侧「命令库」里可以收藏和添加自己的命令')),
    [{ label: '关闭' }], 900);
  close = () => (document.querySelector('.mask .dlg-head .x') as HTMLElement)?.click();
  setTimeout(() => search.focus(), 0);
  await p;
  if (!picked) return undefined;
  remember(picked.id);
  return fillVars(picked, ctx);
}
