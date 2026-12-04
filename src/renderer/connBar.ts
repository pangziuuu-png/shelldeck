import { h, clear, typeTag } from './util';
import { S, onChange, type Conn } from './state';
import { icon, type IconName } from './icons';

/**
 * Header strip at the top of every connection tab (2026-11-30 redesign): type, name, environment,
 * read-only / TLS / jump-host tags, user@host:port on the left; the tab's own buttons on the right.
 * Replaces the floating buttons each tab used to draw over its content.
 */
export function connBar(c: Conn, right: (Node | false | null | undefined)[]): HTMLElement {
  const who = h('span', { class: 'who' });
  const paint = () => {
    // Read the current connection: an edit while the tab is open must show here
    // (user report 2026-12-04 — the header kept the old host / port / name).
    const cur = S.conn(c.id) ?? c;
    const env = S.envOf(cur);
    const jumps = (cur.jumpChain ?? []).map((id) => S.conn(id)?.name).filter(Boolean) as string[];
    clear(who,
      typeTag(cur.type),
      h('span', { class: 'nm', title: cur.name }, cur.name),
      env && h('span', { class: `tag t-${env.kind}` }, env.name),
      cur.readOnly && h('span', { class: 'tag t-ro' }, '只读'),
      (cur as any).tls?.enabled && h('span', { class: 'tag t-muted' }, icon('lock'), 'TLS'),
      h('span', { class: 'hp' }, `${cur.username ? cur.username + '@' : ''}${cur.host}:${cur.port}`),
      jumps.length > 0 && h('span', { class: 'tag t-muted', title: `经 ${jumps.join(' → ')}` }, icon('hop'), '经跳板'));
  };
  paint();
  const bar = h('div', { class: 'ctool' }, who, h('span', { class: 'r' }, ...right));
  // Repaint while the tab is open; stop once it's gone.
  onChange(() => { if (bar.isConnected) paint(); });
  return bar;
}

/** Small icon-only button for the header strip. */
export function barIcon(ic: IconName, title: string, onclick: () => void, pressed?: boolean): HTMLButtonElement {
  const b = h('button', { type: 'button', class: 'ibtn', title, 'aria-label': title, onclick }, icon(ic)) as HTMLButtonElement;
  if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
  return b;
}
/** Small text button with an icon for the header strip. */
export function barBtn(ic: IconName, label: string, onclick: () => void, cls = ''): HTMLButtonElement {
  return h('button', { type: 'button', class: `btn sm ${cls}`, onclick }, icon(ic), label) as HTMLButtonElement;
}

/** Red strip under the header for read-only connections. */
export function roBar(c: Conn): HTMLElement | null {
  if (!c.readOnly) return null;
  const prod = S.envOf(c)?.kind === 'prod';
  return h('div', { class: 'ro-bar' }, icon('shield'), h('span', null, h('b', null, `${prod ? '生产 · ' : ''}只读保护已开`), '：写操作会被拦截，危险命令需输入连接名确认'));
}
