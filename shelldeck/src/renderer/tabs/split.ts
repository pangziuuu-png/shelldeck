import { h, clear, call, toast, modal } from '../util';
import { S } from '../state';
import { ShellTab } from './shell';

interface Cell {
  tab: ShellTab;
  connId: string;
  el: HTMLElement;
  synced: boolean;
}

type Layout = 1 | 2 | 4;

/**
 * Up to four SSH sessions side by side. With sync on, keystrokes typed into any
 * synced cell are mirrored to every other synced cell. Enter is coordinated: the
 * danger check runs once for the group, and the user confirms once.
 */
export class SplitView {
  el: HTMLElement;
  /** The view moved to another window (tab pop-out): rebuild each terminal there. */
  rehost() { for (const c of this.cells) c.tab.rehost(); }
  private grid = h('div', { class: 'split-grid l-4' });
  private side = h('div', { class: 'sync-side' });
  private bar = h('div', { class: 'syncbar off' });
  private cells: Cell[] = [];
  private sync: boolean;
  private layout: Layout = 4;
  private focused = 0;
  onChange?: (count: number, syncOn: boolean) => void;
  pickConn?: () => Promise<string | undefined>;

  constructor(connIds: string[], sync: boolean) {
    this.sync = sync;
    this.layout = connIds.length <= 1 ? 1 : connIds.length === 2 ? 2 : 4;
    this.el = h('div', { class: 'pane split-pane' }, h('div', { class: 'split-main' }, this.grid, this.bar), this.side);
    for (const id of connIds) this.addCell(id);
    this.render();
  }

  connIds() {
    return this.cells.map((c) => c.connId);
  }

  private addCell(connId: string) {
    const conn = S.conn(connId);
    if (!conn) return;
    const tab = new ShellTab(conn);
    // Cells are compact: hide the per-session file panel; it's one toggle away.
    // The tab's root is a `.pane`, normally hidden unless it's the active tab;
    // inside a split cell it's always visible, so mark it permanently on.
    tab.el.classList.add('no-sftp', 'on', 'in-cell');
    const dot = h('span', { class: 'dot off' });
    tab.onTitle = (s) => (dot.className = `dot ${s === 'ok' ? '' : s === 'warn' ? 'warn' : 'off'}`);
    const cell: Cell = { tab, connId, el: h('div'), synced: true };
    const badge = h('span', { class: 'bd', onclick: (e: Event) => { e.stopPropagation(); cell.synced = !cell.synced; this.render(); } });
    const idx = () => this.cells.indexOf(cell);
    cell.el = h('div', { class: 'cell', onmousedown: () => { this.focused = idx(); this.paintFocus(); } },
      h('div', { class: 'ch', ondblclick: () => tab.toggleSftp() }, dot, `${conn.name} · ${conn.host}`, badge,
        h('span', { class: 'd', title: '移出分屏', style: { cursor: 'pointer', marginLeft: '6px' }, onclick: (e: Event) => { e.stopPropagation(); this.removeCell(cell); } }, '✕')),
      h('div', { class: 'cb' }, tab.el));
    (cell.el as any).__badge = badge;

    // Fan out keystrokes (non-Enter) to the other synced, connected cells.
    tab.onBroadcast = (d) => {
      if (!this.sync || !cell.synced) return;
      for (const other of this.cells) if (other !== cell && other.synced && other.tab.connected) other.tab.feed(d);
    };
    // Coordinate Enter across the group.
    tab.onEnter = (line, unknown) => this.groupEnter(cell, line, unknown);
    this.cells.push(cell);
  }

  private async groupEnter(origin: Cell, line: string, unknown: boolean) {
    const group = this.sync && origin.synced
      ? this.cells.filter((c) => c.synced && c.tab.connected)
      : [origin];
    if (group.length <= 1) {
      await origin.tab.submit(line, unknown);
      return;
    }
    // One danger check + one confirmation for the whole group. The main process
    // issues a single-use token bound to these sessions and this exact line.
    let token: string | undefined;
    if (line.trim() && !unknown) {
      const v = await call<{ danger: boolean; reason?: string }>('shellVerdict', line);
      const needsConfirm = v.danger && group.some((c) => S.conn(c.connId)?.confirmDanger);
      if (needsConfirm) {
        const ok = await this.confirmGroup(group, line, v.reason ?? '危险命令');
        if (!ok) {
          for (const c of group) c.tab.cancelLine();
          return;
        }
        try {
          token = await call<string>('syncConfirm', group.map((c) => c.tab.sessionId!), line, '确认');
        } catch (e: any) {
          toast(e.message, 'err');
          for (const c of group) c.tab.cancelLine();
          return;
        }
      }
    }
    await Promise.all(group.map((c) => c.tab.submit(line, unknown, token)));
  }

  private async confirmGroup(group: Cell[], line: string, reason: string): Promise<boolean> {
    const names = group.map((c) => S.conn(c.connId)?.name ?? '?');
    const input = h('input', { class: 'in', placeholder: '确认' }) as HTMLInputElement;
    const body = h('div', { class: 'danger-box' },
      h('div', { class: 'r', style: { fontWeight: '600', marginBottom: '8px' } }, `⚠ ${reason}`),
      h('pre', { class: 'mono cmd-preview' }, line),
      h('div', { style: { margin: '10px 0 4px' } }, `将在以下 ${group.length} 个会话同时执行：`),
      h('div', { class: 'd', style: { marginBottom: '10px', lineHeight: '1.7' } }, names.join('、')),
      h('div', { class: 'd', style: { margin: '6px 0' } }, '输入', h('span', { class: 'mono hl' }, ' 确认 '), '两个字后执行'),
      input);
    const r = await modal<boolean>('确认在多个会话执行危险命令', body, [
      { label: '取消' },
      { label: '全部执行', kind: 'dan', act: () => { if (input.value.trim() !== '确认') throw new Error('请输入「确认」'); return true; } },
    ], 560);
    return r === true;
  }

  private removeCell(cell: Cell) {
    cell.tab.dispose();
    this.cells = this.cells.filter((c) => c !== cell);
    if (this.focused >= this.cells.length) this.focused = Math.max(0, this.cells.length - 1);
    this.render();
  }

  private async addFromPicker() {
    if (this.cells.length >= 4) return toast('分屏最多 4 个会话', 'err');
    const id = await this.pickConn?.();
    if (!id) return;
    this.addCell(id);
    if (this.layout < this.cells.length) this.layout = this.cells.length > 2 ? 4 : 2;
    this.render();
  }

  private paintFocus() {
    this.cells.forEach((c, i) => c.el.classList.toggle('focus', i === this.focused));
  }

  private render() {
    const syncedCount = this.cells.filter((c) => c.synced && c.tab.connected).length;
    this.grid.className = `split-grid l-${this.layout}`;
    clear(this.grid, this.cells.map((c) => c.el));
    for (const c of this.cells) {
      c.el.classList.toggle('sync', this.sync && c.synced);
      const b = (c.el as any).__badge as HTMLElement;
      b.className = `bd ${this.sync && c.synced ? 'on' : 'no'}`;
      b.textContent = !this.sync ? '' : c.synced ? '● 同步' : '未同步';
      b.style.display = this.sync ? '' : 'none';
    }
    this.paintFocus();

    clear(this.bar,
      this.sync
        ? [h('b', null, '⚡ 多会话同步'), h('span', null, `输入将同时发送到 ${this.cells.filter((c) => c.synced).length} 个会话；危险命令只需确认一次`),
           h('button', { class: 'btn', style: { marginLeft: 'auto' }, onclick: () => this.setSync(false) }, '退出同步')]
        : [h('span', null, '同步已关闭，各会话独立输入'), h('button', { class: 'btn pri', style: { marginLeft: 'auto' }, onclick: () => this.setSync(true) }, '⚡ 开启同步')]);
    this.bar.className = `syncbar ${this.sync ? '' : 'off'}`;

    clear(this.side,
      h('h5', null, '同步到这些会话'),
      h('p', null, '勾选的会话会收到同样的键盘输入。危险命令仍会拦截，只需确认一次，对所有勾选会话生效。'),
      this.cells.map((c) => h('label', { class: 'chk', style: { display: 'flex', padding: '6px 4px' } },
        h('input', { type: 'checkbox', checked: c.synced, onchange: (e: any) => { c.synced = e.target.checked; this.render(); } }),
        S.conn(c.connId)?.name ?? '?',
        h('small', { class: 'd', style: { marginLeft: 'auto' } }, c.tab.connected ? '' : '未连接'))),
      h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' } },
        h('button', { class: 'btn', onclick: () => { this.cells.forEach((c) => (c.synced = true)); this.render(); } }, '全选'),
        h('button', { class: 'btn', onclick: () => { this.cells.forEach((c) => (c.synced = false)); this.render(); } }, '全不选'),
        h('button', { class: 'btn', onclick: () => this.addFromPicker() }, '＋ 添加会话')),
      h('h5', { style: { marginTop: '22px' } }, '布局'),
      h('div', { class: 'rad', style: { marginTop: '8px' } },
        ([[1, '单屏'], [2, '左右'], [4, '四宫格']] as [Layout, string][]).map(([l, t]) =>
          h('span', { class: this.layout === l ? 'on' : '', onclick: () => { this.layout = l; this.render(); requestAnimationFrame(() => this.cells.forEach((c) => c.tab.refit())); } }, t))),
      h('div', { class: 'd', style: { fontSize: '11.5px', marginTop: '18px', lineHeight: '1.7' } }, `已连接 ${syncedCount} / ${this.cells.length}。双击会话标题栏可显示文件面板。`));
    this.onChange?.(this.cells.length, this.sync);
  }

  private setSync(on: boolean) {
    this.sync = on;
    this.render();
    this.focus();
  }

  focus() {
    // Refit every cell (layout may have changed), but only focus one.
    requestAnimationFrame(() => {
      this.cells.forEach((c) => c.tab.refit());
      this.cells[this.focused]?.tab.focus();
    });
    // Connection state changes asynchronously; refresh the "未连接" hints shortly after.
    setTimeout(() => this.render(), 1500);
  }

  dispose() {
    for (const c of this.cells) c.tab.dispose();
  }
}
