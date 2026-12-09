import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { h, clear, call, toast, fmtBytes, fmtTime, guarded, confirmDanger, modal, contextMenu } from '../util';
import { SearchAddon } from '@xterm/addon-search';
import { SerializeAddon } from '@xterm/addon-serialize';
import { S, Conn } from '../state';
import { pickCommand } from '../commandPicker';
import { settings, termTheme, matches, onSettings } from '../settings';
import { split } from '../splitter';
import { MonitorPanel } from '../monitorPanel';
import { netProbeView, type NetProbeOpts } from '../netProbe';
import { connBar, barIcon, barBtn, roBar } from '../connBar';
import { icon } from '../icons';

/** Right-hand panel of an SSH tab. */
type SideKind = 'files' | 'monitor' | 'probe';
const SIDES: [SideKind, string][] = [['files', '文件'], ['monitor', '监控'], ['probe', '探测']];

/** Set by main.ts: open the toolbox 网络探测 tool with this prefill (avoids a circular import). */
let probeOpener: ((p: NetProbeOpts) => void) | undefined;
export function setProbeOpener(f: (p: NetProbeOpts) => void) { probeOpener = f; }
function openProbeInToolbox(p: NetProbeOpts) { probeOpener?.(p); }

/** onSettings returns nothing; wrap it so tabs can unsubscribe on dispose. */
const settingsSubs = new Set<() => void>();
onSettings(() => settingsSubs.forEach((f) => f()));
function onSettingsChange(f: () => void) {
  settingsSubs.add(f);
  return () => settingsSubs.delete(f);
}

/** Brief inline confirmation near the cursor; cheaper than a toast for copy feedback. */
function flash(text: string) {
  const el = h('div', { class: 'flash' }, `✓ ${text}`);
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 900);
}

interface FileEntry { name: string; dir: boolean; link: boolean; size: number; mtime: number; mode: string }
interface TreeProgress { files: number; totalFiles: number; bytes: number; totalBytes: number; current: string }

const posix = {
  join: (a: string, b: string) => (a.endsWith('/') ? a + b : `${a}/${b}`),
  dirname: (p: string) => (p === '/' ? '/' : p.replace(/\/[^/]+\/?$/, '') || '/'),
};

export class ShellTab {
  el: HTMLElement;
  private term: Terminal;
  private fit!: FitAddon;
  private serialize!: SerializeAddon;
  private termBox!: HTMLElement;
  private sid?: string;
  private off: (() => void)[] = [];
  /** Best-effort echo of what the user typed on the current line, for guard + history. */
  private line = '';
  private cwd = '/';
  private follow = true;
  private files: HTMLElement;
  /** Which right-hand panel shows: SFTP files or the host monitor. Remembered across tabs. */
  private side: SideKind = (['monitor', 'probe'].includes(localStorage.getItem('sd.shell.side') ?? '') ? localStorage.getItem('sd.shell.side') : 'files') as SideKind;
  private probeEl!: HTMLElement;
  /** Session the 探测 panel was built for ('' = never built), so a reconnect rebuilds it. */
  private probeSid: string | undefined = '';
  private sftpEl!: HTMLElement;
  private monitor!: MonitorPanel;
  private pathInput: HTMLInputElement;
  private queue: HTMLElement = h('div', { class: 'xfer', hidden: true, 'aria-label': '传输' });
  private jobs = new Map<string, { row: HTMLElement; bar: HTMLElement; txt: HTMLElement }>();
  private search!: SearchAddon;
  /** Session id whose output is being logged (survives reconnects via logMove). */
  private loggedSid?: string;
  private logFile?: string;
  private logBtn = h('button', { title: '把终端输出保存到日志文件' }, '● 录制') as HTMLButtonElement;
  private bar!: HTMLElement;
  private sideBtn!: HTMLButtonElement;
  private searchBar?: HTMLElement;
  onTitle?: (state: 'ok' | 'off' | 'warn') => void;
  /** Set by the tab host: open this connection in a split view (header button). */
  onSplit?: () => void;
  /** Called with raw input so the sync manager can fan it out to peers. */
  onBroadcast?: (data: string) => void;

  /** A fresh xterm with the app's settings and addons (the terminal is rebuilt on window moves). */
  private makeTerm(): Terminal {
    const st = settings();
    const t = new Terminal({
      fontFamily: st.fontFamily,
      fontSize: st.fontSize,
      lineHeight: st.lineHeight,
      cursorBlink: true,
      scrollback: 10000,
      allowProposedApi: true,
      allowTransparency: true,
      theme: termTheme(),
    });
    this.fit = new FitAddon();
    t.loadAddon(this.fit);
    this.search = new SearchAddon();
    t.loadAddon(this.search);
    this.serialize = new SerializeAddon();
    t.loadAddon(this.serialize);
    return t;
  }

  /** Handlers that live on the xterm instance itself (re-attached when it's rebuilt). */
  private wireTerm() {
    // OSC 7 cwd marker emitted by the prompt hook installed on connect.
    this.term.parser.registerOscHandler(7, (data) => {
      if (data.startsWith('sd:')) {
        this.cwd = data.slice(3);
        if (this.follow) this.cd(this.cwd);
      }
      return true;
    });
    // Configurable copy / paste / search shortcuts; Ctrl/Shift+Insert always work as a fallback,
    // so plain Ctrl+C stays SIGINT. Returning false stops xterm from also handling the key.
    this.term.attachCustomKeyEventHandler((e) => {
      if (e.type !== 'keydown') return true;
      if (matches(e, 'copy') || (e.ctrlKey && e.code === 'Insert')) {
        const sel = this.term.getSelection();
        if (sel) navigator.clipboard.writeText(sel).then(() => flash('已复制'));
        return false;
      }
      if (matches(e, 'paste') || (e.shiftKey && e.code === 'Insert')) {
        navigator.clipboard.readText().then((t) => { if (t) this.paste(t); });
        return false;
      }
      if (matches(e, 'search')) {
        this.openSearch();
        return false;
      }
      // App-level shortcuts (close tab, sync, duplicate) must reach the window handler.
      if (matches(e, 'closeTab') || matches(e, 'toggleSync') || matches(e, 'dupSession') || matches(e, 'nextTab') || matches(e, 'prevTab') || matches(e, 'findConn') || matches(e, 'toggleSide')) return false;
      return true;
    });
    this.term.onData((d) => this.onInput(d));
  }

  /**
   * The pane moved to another window (tab pop-out / back). xterm binds to the document and window
   * it was opened in, so it's rebuilt in the new one from a snapshot of the screen + scrollback.
   * The SSH session, the file panel and everything else stay as they are.
   */
  rehost() {
    const snap = this.serialize.serialize({ scrollback: 10000 });
    const opened = !!this.term.element;
    this.term.dispose();
    this.term = this.makeTerm();
    this.wireTerm();
    this.observeSize();
    if (!opened) return; // not shown yet: the first open in the constructor's rAF still happens
    this.term.open(this.termBox);
    this.term.write(snap);
    const view = this.termBox.ownerDocument.defaultView ?? window;
    view.requestAnimationFrame(() => { this.resize(); this.term.focus(); });
  }

  /**
   * Re-fit when the terminal box changes size. The observer is created from the window the pane
   * is in: one from the main window doesn't report elements living in a pop-out window.
   */
  private ro?: ResizeObserver;
  private observeSize() {
    this.ro?.disconnect();
    const View = (this.termBox.ownerDocument.defaultView ?? window) as Window & typeof globalThis;
    this.ro = new View.ResizeObserver(() => this.resize());
    this.ro.observe(this.termBox);
  }

  constructor(readonly conn: Conn) {
    this.term = this.makeTerm();
    // Live-apply theme/font changes from the settings page.
    const unsub = onSettingsChange(() => {
      const s = settings();
      this.term.options.theme = termTheme();
      this.term.options.fontFamily = s.fontFamily;
      this.term.options.fontSize = s.fontSize;
      this.term.options.lineHeight = s.lineHeight;
      requestAnimationFrame(() => this.resize());
    });
    this.off.push(unsub);

    const termBox = this.termBox = h('div', { class: 'term-wrap' });
    // Header strip, exactly the design's buttons (2026-11-30): 录制 · 命令库 | 搜索 · 分屏 · 重连 · 侧栏.
    // 粘贴 and 命令历史 are in the terminal's right-click menu; 探测 is a tab of the side panel.
    this.logBtn.className = 'btn sm';
    const splitBtn = barIcon('layout-split', '在分屏中打开', () => this.onSplit?.());
    this.bar = connBar(conn, [
      this.logBtn,
      barBtn('cmdlist', '命令库', () => this.openPicker()),
      h('span', { class: 'vsep' }),
      barIcon('search', '终端内搜索（Ctrl+F）', () => this.openSearch()),
      splitBtn,
      barIcon('refresh', '重新连接', () => this.reconnect()),
      (this.sideBtn = barIcon('panel', '显示 / 隐藏文件面板', () => this.toggleSftp(), true)),
    ]);

    this.pathInput = h('input', { class: 'in mono', onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { this.follow = false; this.cd(this.pathInput.value); } } }) as HTMLInputElement;
    this.files = h('div', { class: 'list' });
    this.setupDrop();
    const followBtn = barIcon('link', '跟随终端目录', () => undefined);
    const syncFollow = () => followBtn.setAttribute('aria-pressed', String(this.follow));
    followBtn.onclick = () => { this.follow = !this.follow; syncFollow(); if (this.follow) this.cd(this.cwd); };
    syncFollow();

    // Right-hand panel: 文件 (SFTP), 监控 or 探测, switched by one tab strip across its top
    // (2026-11-30 redesign; was a segmented control repeated in each panel's header).
    const sideTabs = h('div', { class: 'subtabs side-tabs', role: 'tablist', 'aria-label': '侧栏' },
      SIDES.map(([k, l]) => h('button', { type: 'button', role: 'tab', 'data-side': k, 'aria-selected': String(this.side === k), onclick: () => this.setSide(k) }, l)));
    const sftp = h('div', { class: 'sftp sftp-files' },
      h('div', { class: 'sftp-path' }, followBtn, this.pathInput),
      h('div', { class: 'sftp-acts' },
        barIcon('upload', '上传文件', () => this.pickUpload()),
        barIcon('folder', '上传文件夹', () => this.pickUploadFolder()),
        barIcon('plus', '新建目录', () => this.mkdir()),
        h('span', { class: 'grow' }),
        barIcon('refresh', '刷新', () => this.cd(this.pathInput.value))),
      this.files,
      this.queue,
    );
    // Design (2026-11-30): the terminal takes the whole left side; transfers show at the bottom of
    // the file panel (hidden while empty, see addJob).
    const left = h('div', { class: 'tp-left' }, termBox);
    // The right slot holds the file panel and the monitor; only one shows at a time.
    // The splitter sizes the slot, so switching never changes the width.
    this.sftpEl = sftp;
    this.monitor = new MonitorPanel(() => this.side === 'monitor' && this.el.classList.contains('on') && !this.el.classList.contains('no-sftp'), h('span', { class: 'd', style: { fontSize: '11.5px' } }, '只读采样'));
    // 网络探测: built on first use, so an unused panel never polls or holds state.
    this.probeEl = h('div', { class: 'sftp sftp-probe' }, h('div', { class: 'sh' }, h('span', { class: 'd', style: { fontSize: '11.5px' } }, '从这台服务器探测 · 只执行只读命令')));
    const slot = h('div', { class: 'sftp side-slot' }, sideTabs, sftp, this.monitor.el, this.probeEl);
    const row = h('div', { class: 'tp-row' });
    split(row, left, slot, { axis: 'x', key: 'shell.sftp', sized: 'b', def: 420, min: 220, max: () => Math.max(260, row.clientWidth - 320) });
    this.el = h('div', { class: 'pane term-pane2 conn' }, this.bar, roBar(conn), row);
    this.applySide();

    requestAnimationFrame(() => {
      this.term.open(termBox);
      // fit() throws if the pane has no layout yet (e.g. opened while hidden or
      // while another tab is mounting). Don't let that abort connect() — the
      // ResizeObserver re-fits once the pane gets a size.
      try {
        this.fit.fit();
      } catch {
        /* no layout yet */
      }
      this.connect();
    });
    // Right-click: paste directly, or a context menu — configurable in settings.
    termBox.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (settings().rightClick === 'paste') {
        navigator.clipboard.readText().then((t) => { if (t && this.sid) this.paste(t); });
        return;
      }
      const sel = this.term.getSelection();
      contextMenu(e.clientX, e.clientY, [
        { label: '复制', disabled: !sel, act: () => navigator.clipboard.writeText(sel).then(() => flash('已复制')) },
        { label: '粘贴', act: () => navigator.clipboard.readText().then((t) => { if (t) this.paste(t); }) },
        { label: '全选', act: () => this.term.selectAll() },
        '-',
        { label: '搜索…', act: () => this.openSearch() },
        { label: '清屏', act: () => this.term.clear() },
        '-',
        { label: '命令历史…', act: () => this.showHistory() },
        { label: '网络探测（从这台服务器）', act: () => this.openProbe() },
      ]);
    });
    this.observeSize();
    // Copy-on-select (configurable): only when the user finishes a mouse selection in the terminal.
    // xterm's onSelectionChange also fires when search ↑/↓ selects a match and while streaming
    // output moves an old selection, which used to copy (and toast 已复制) with nobody touching it.
    termBox.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      // The search bar lives inside termBox too: clicking its ↑ / ↓ selects a match, which is
      // not the user selecting text. Only presses on the terminal itself count.
      const t = e.target as Node | null;
      if (!t || !this.term.element?.contains(t)) return;
      const doc = termBox.ownerDocument;
      const up = () => {
        doc.removeEventListener('mouseup', up, true);
        // xterm finalises the selection in its own mouseup handler; read it after that.
        setTimeout(() => {
          if (!settings().copyOnSelect) return;
          const sel = this.term.getSelection();
          if (sel) navigator.clipboard.writeText(sel).then(() => flash('已复制'));
        });
      };
      doc.addEventListener('mouseup', up, true);
    });

    this.wireTerm();
    this.off.push(window.sd.on('shell:data', (sid: string, d: string) => sid === this.sid && this.term.write(d)));
    this.off.push(window.sd.on('session:closed', (sid: string, info?: { unexpected?: boolean }) => {
      if (sid !== this.sid) return;
      this.sid = undefined;
      this.onTitle?.('off');
      if (info?.unexpected && !this.disposed && settings().autoReconnect) this.scheduleReconnect();
      else this.term.write('\r\n\x1b[33m[连接已断开，点击右上角「重连」]\x1b[0m\r\n');
    }));
    // rz / sz: the main process runs the ZMODEM protocol; we only show progress.
    let zmJob: string | undefined;
    this.off.push(window.sd.on('zm:event', (sid: string, ev: any) => {
      if (sid !== this.sid) return;
      if (ev.type === 'ask') {
        this.term.write(`\r\n\x1b[90m[${ev.kind === 'upload' ? 'rz：请在弹出的窗口中选择要上传的文件' : `sz：选择 ${ev.name} 的保存位置`}]\x1b[0m\r\n`);
      } else if (ev.type === 'progress') {
        zmJob ??= this.addJob(`${ev.dir === 'up' ? 'rz' : 'sz'} ${ev.name}`, ev.dir);
        this.progress(zmJob, ev.done, ev.total);
      } else if (ev.type === 'done') {
        if (zmJob) this.finishJob(zmJob, ev.ok, ev.ok ? '完成' : '失败');
        zmJob = undefined;
        toast(ev.msg, ev.ok ? 'ok' : 'err');
        if (ev.ok) this.cd(this.pathInput.value);
      }
    }));
    this.logBtn.onclick = () => (this.loggedSid ? this.stopLog() : this.startLog());
    this.off.push(window.sd.on('edit:event', (ev: { type: string; remote: string; msg?: string }) => {
      const name = ev.remote.split('/').pop();
      if (ev.type === 'uploaded') {
        toast(`✓ 已保存到服务器：${ev.remote}`, 'ok');
        if (posix.dirname(ev.remote) === this.pathInput.value) this.cd(this.pathInput.value);
      } else if (ev.type === 'error') {
        toast(`✗ ${name} 未上传：${ev.msg}`, 'err');
      }
    }));
    this.off.push(window.sd.on('transfer:progress', (job: string, done: number, total: number, tree?: TreeProgress) => this.progress(job, done, total, tree)));
  }

  private disposed = false;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private retries = 0;
  /** Last cwd before a drop; restored after an automatic reconnect. */
  private lastCwd?: string;

  private async connect(restoreCwd?: string): Promise<boolean> {
    this.term.write(`\x1b[90m正在连接 ${this.conn.username}@${this.conn.host}:${this.conn.port}` + (this.conn.jumpChain.length ? ` (经 ${this.conn.jumpChain.map((id) => S.conn(id)?.name).join(' → ')})` : '') + ' …\x1b[0m\r\n');
    try {
      const r = await call<{ sid: string; home?: string }>('openSession', this.conn.id, this.term.cols, this.term.rows);
      if (this.disposed) { call('closeSession', r.sid); return false; }
      const prevSid = this.loggedSid;
      this.sid = r.sid;
      this.retries = 0;
      this.onTitle?.('ok');
      this.monitor?.setSession(r.sid);
      if (prevSid) {
        await call('logMove', prevSid, r.sid);
        this.loggedSid = r.sid;
      } else if (settings().autoLog) {
        await this.startLog(true);
      }
      this.cwd = r.home ?? '/';
      // r.home is the SFTP view of the login dir; the shell starts there too.
      // Skip the cd when the user was already there, so no stray command appears.
      if (restoreCwd && restoreCwd !== this.cwd && restoreCwd !== r.home) {
        // Return to where the user was. Quote for the shell; strip control chars.
        const safe = restoreCwd.replace(/[\x00-\x1f]/g, '').replace(/'/g, `'\\''`);
        call('shellWrite', this.sid, `cd '${safe}'\r`);
        this.cwd = restoreCwd;
      }
      this.cd(this.cwd);
      this.term.focus();
      return true;
    } catch (e: any) {
      this.term.write(`\x1b[31m✗ ${e.message}\x1b[0m\r\n`);
      this.onTitle?.('warn');
      return false;
    }
  }

  /** Exponential backoff: 2s, 4s, 8s … capped at 30s, up to 10 tries. */
  private scheduleReconnect() {
    clearTimeout(this.retryTimer);
    this.lastCwd = this.cwd;
    if (this.retries >= 10) {
      this.term.write('\r\n\x1b[31m[自动重连已放弃，点击右上角「重连」手动重试]\x1b[0m\r\n');
      return;
    }
    const delay = Math.min(30, 2 ** (this.retries + 1));
    this.retries++;
    this.term.write(`\r\n\x1b[33m[连接已断开，${delay} 秒后自动重连（第 ${this.retries} 次）… 按任意键立即重连]\x1b[0m\r\n`);
    this.onTitle?.('warn');
    this.retryTimer = setTimeout(async () => {
      if (this.disposed || this.sid) return;
      const ok = await this.connect(this.lastCwd);
      if (ok) {
        this.term.write('\x1b[32m[已重新连接]\x1b[0m\r\n');
      } else if (!this.disposed) this.scheduleReconnect();
    }, delay * 1000);
  }

  reconnect() {
    clearTimeout(this.retryTimer);
    this.retries = 0;
    const cwd = this.sid ? undefined : this.lastCwd;
    if (this.sid) call('closeSession', this.sid);
    this.sid = undefined;
    this.connect(cwd);
  }

  /**
   * FitAddon measures with the main window's getComputedStyle, which gives nothing usable for an
   * element in a pop-out window. Measure in the terminal's own window instead.
   */
  private fitTerm() {
    const el = this.term.element;
    const view = el?.ownerDocument.defaultView;
    const cell = (this.term as any)._core?._renderService?.dimensions?.css?.cell;
    if (!el || !el.parentElement || !view || !cell?.width || !cell?.height) { this.fit.fit(); return; }
    const pcs = view.getComputedStyle(el.parentElement), ecs = view.getComputedStyle(el);
    const scrollbar = this.term.options.scrollback === 0 ? 0 : 14;
    const hgt = parseInt(pcs.height) - (parseInt(ecs.paddingTop) + parseInt(ecs.paddingBottom));
    const wid = Math.max(0, parseInt(pcs.width)) - (parseInt(ecs.paddingLeft) + parseInt(ecs.paddingRight)) - scrollbar;
    const cols = Math.max(2, Math.floor(wid / cell.width)), rows = Math.max(1, Math.floor(hgt / cell.height));
    if (Number.isFinite(cols) && Number.isFinite(rows) && (cols !== this.term.cols || rows !== this.term.rows)) this.term.resize(cols, rows);
  }

  private resize() {
    try {
      this.fitTerm();
      if (this.sid && this.term.cols > 0 && this.term.rows > 0) call('shellResize', this.sid, this.term.cols, this.term.rows);
    } catch {
      /* no layout yet; ResizeObserver will retry */
    }
  }

  private paintLogBtn() {
    const on = !!this.loggedSid;
    clear(this.logBtn, icon('record'), on ? '录制中' : '录制');
    this.logBtn.className = `btn sm ${on ? 'dan' : ''}`;
    this.logBtn.setAttribute('aria-pressed', String(on));
    this.logBtn.title = this.logFile ? `正在录制到：${this.logFile}` : '把终端输出保存到日志文件';
  }

  private async startLog(quiet = false) {
    if (!this.sid) return toast('未连接', 'err');
    try {
      const dir = settings().logDir || undefined;
      this.logFile = await call<string>('logStart', this.sid, dir);
      this.loggedSid = this.sid;
      this.paintLogBtn();
      if (!quiet) toast(`开始录制：${this.logFile}`, 'ok');
    } catch (e: any) {
      toast(`无法开始录制：${e.message}`, 'err');
    }
  }

  private async stopLog() {
    const sid = this.loggedSid;
    if (!sid) return;
    this.loggedSid = undefined;
    const file = await call<string | null>('logStop', sid).catch(() => null);
    this.paintLogBtn();
    if (file && !this.disposed) {
      toast(`日志已保存：${file}`, 'ok');
      window.sd.dlg.showItem(file);
    }
    this.logFile = undefined;
  }

  /** Swap the right-hand panel between 文件 / 监控 / 探测; the choice sticks for new tabs too. */
  setSide(side: SideKind) {
    this.side = side;
    localStorage.setItem('sd.shell.side', side);
    this.applySide();
  }
  private applySide() {
    // Every segmented control (one per panel header) must show the current choice.
    for (const b of this.el.querySelectorAll<HTMLElement>('.side-tabs [data-side]')) {
      b.setAttribute('aria-selected', String(b.dataset.side === this.side));
    }
    this.sftpEl.style.display = this.side === 'files' ? '' : 'none';
    this.monitor.el.style.display = this.side === 'monitor' ? '' : 'none';
    // The probe panel needs display:flex!important to beat the .sftp grid, so an inline
    // display:none can't hide it: toggle a class instead.
    this.probeEl.classList.toggle('on', this.side === 'probe');
    // Build on first use, and rebuild after a reconnect (the session id changed).
    if (this.side === 'probe' && this.probeSid !== this.sid) {
      this.probeSid = this.sid;
      this.probeEl.querySelector('.np')?.remove();
      this.probeEl.append(netProbeView({
        host: this.conn.host,
        ports: String(this.conn.port),
        mode: 'ping',
        sid: this.sid,
        compact: true,
        onToToolbox: (p) => openProbeInToolbox(p),
      }));
    }
    this.monitor.kick();
  }
  /** Show the 探测 panel, optionally on a given target (from the terminal toolbar). */
  openProbe() {
    this.setSide('probe');
  }
  /** Called when the tab is shown or hidden, so the monitor only polls while visible. */
  visibilityChanged() { this.monitor?.kick(); }

  toggleSftp() {
    this.el.classList.toggle('no-sftp');
    this.sideBtn?.setAttribute('aria-pressed', String(!this.el.classList.contains('no-sftp')));
    this.monitor?.kick();
    requestAnimationFrame(() => this.resize());
  }

  /** In-terminal search bar (Ctrl+Shift+F by default). */
  openSearch() {
    if (this.searchBar) {
      (this.searchBar.querySelector('input') as HTMLInputElement).select();
      return;
    }
    const opts = { caseSensitive: false, decorations: { matchOverviewRuler: '#e0a84a', activeMatchColorOverviewRuler: '#4cc38a', matchBackground: '#5a4a1a', activeMatchBackground: '#2e8b5f' } };
    const count = h('span', { class: 'd', style: { fontSize: '11.5px', minWidth: '60px' } });
    const input = h('input', {
      class: 'in', placeholder: '搜索终端输出…', style: { width: '220px', padding: '3px 8px' },
      oninput: () => this.search.findNext(input.value, { ...opts, incremental: true }),
      onkeydown: (e: KeyboardEvent) => {
        if (e.key === 'Enter') { e.shiftKey ? this.search.findPrevious(input.value, opts) : this.search.findNext(input.value, opts); }
        if (e.key === 'Escape') close();
      },
    }) as HTMLInputElement;
    const close = () => {
      this.search.clearDecorations();
      this.searchBar?.remove();
      this.searchBar = undefined;
      this.term.focus();
    };
    this.search.onDidChangeResults((r) => (count.textContent = r.resultCount ? `${r.resultIndex + 1} / ${r.resultCount}` : input.value ? '无匹配' : ''));
    this.searchBar = h('div', { class: 'term-search' }, input, count,
      h('button', { class: 'icon-btn', title: '上一个 (Shift+Enter)', onclick: () => this.search.findPrevious(input.value, opts) }, '↑'),
      h('button', { class: 'icon-btn', title: '下一个 (Enter)', onclick: () => this.search.findNext(input.value, opts) }, '↓'),
      h('button', { class: 'icon-btn', title: '关闭 (Esc)', onclick: close }, '✕'));
    this.el.querySelector('.term-wrap')!.appendChild(this.searchBar);
    input.focus();
  }

  focus() {
    requestAnimationFrame(() => { this.resize(); this.term.focus(); });
  }

  /** Re-fit to the container without taking focus (split layout changes). */
  refit() {
    this.resize();
  }

  /**
   * Track the current input line so Enter can be checked by the guard before it's sent.
   * Escape sequences (arrows, history recall) make the tracked line unreliable, so
   * we mark it unknown and skip the check rather than guess.
   */
  private unknown = false;
  /**
   * Handle one chunk of input. `fromSync` means another tab already broadcast it;
   * `presetConfirm` is a connection-name confirmation obtained once for the whole
   * sync group, so a danger command doesn't prompt separately in every session.
   */
  private async onInput(d: string, fromSync = false, presetConfirm?: string) {
    if (!this.sid) {
      // Any key while waiting to reconnect: retry now instead of waiting out the backoff.
      if (!fromSync && this.retryTimer && !this.disposed) {
        clearTimeout(this.retryTimer);
        this.retryTimer = undefined;
        if (await this.connect(this.lastCwd)) this.term.write('\x1b[32m[已重新连接]\x1b[0m\r\n');
        else this.scheduleReconnect();
      }
      return;
    }
    // Fan out local keystrokes (not Enter — Enter is coordinated below so the
    // guard prompt happens once for the group).
    if (!fromSync && d !== '\r' && this.onBroadcast) this.onBroadcast(d);
    if (d === '\r') {
      const line = this.line;
      this.line = '';
      const wasUnknown = this.unknown;
      this.unknown = false;
      if (!fromSync && this.onEnter) {
        // Sync leader: let the manager run the guard once and drive every peer.
        await this.onEnter(line, wasUnknown);
        return;
      }
      await this.submit(line, wasUnknown, presetConfirm);
      return;
    }
    if (d === '\x7f' || d === '\b') this.line = this.line.slice(0, -1);
    else if (d === '\x03' || d === '\x15') this.line = '';
    else if (d.startsWith('\x1b') || d === '\t') this.unknown = true;
    else if (d >= ' ' || d.length > 1) this.line += d.replace(/[\r\n]+$/, '');
    call('shellWrite', this.sid, d);
  }

  /** Sync leader hook: receives the completed line instead of executing it locally. */
  onEnter?: (line: string, unknown: boolean) => Promise<void>;

  /** Current tracked input line, for the sync manager's guard check. */
  get currentLine() {
    return this.line;
  }

  /**
   * Run guard checks on `line` and send Enter. Returns false if the user cancelled.
   * With `confirm`, the danger prompt is skipped (already confirmed for the group).
   */
  async submit(line: string, unknown: boolean, confirm?: string): Promise<boolean> {
    if (!this.sid) return false;
    if (line.trim() && !unknown) {
      const r = await call<{ ok: boolean; reason?: string }>('shellCheck', this.sid, line, confirm);
      if (!r.ok) {
        const name = await confirmDanger(this.conn.name, r.reason ?? '危险命令', line);
        if (name === undefined) {
          // Cancel: clear the line on the remote side (Ctrl+U) instead of executing.
          call('shellWrite', this.sid, '\x15');
          this.term.focus();
          return false;
        }
        await call('shellCheck', this.sid, line, name);
      }
    }
    call('shellWrite', this.sid, '\r');
    return true;
  }

  get sessionId() {
    return this.sid;
  }

  /** Clear the remote input line without running it (sync cancel). */
  cancelLine() {
    if (this.sid) call('shellWrite', this.sid, '\x15');
    this.line = '';
  }

  get connected() {
    return !!this.sid;
  }

  /** Feed raw input from a sync peer. */
  async feed(d: string) {
    await this.onInput(d, true);
  }

  /**
   * Paste text, routing newlines through onInput so each completed line is still
   * checked by the guard. Normalizes CRLF; a trailing newline runs the last line too.
   */
  private async paste(text: string) {
    if (!this.sid) return;
    const norm = text.replace(/\r\n?/g, '\n');
    const parts = norm.split('\n');
    for (let i = 0; i < parts.length; i++) {
      if (parts[i]) await this.onInput(parts[i]);
      if (i < parts.length - 1) await this.onInput('\r');
    }
    this.term.focus();
  }

  /** Insert text at the prompt as if typed (no Enter, so the user can review). */
  private type(text: string) {
    if (!this.sid) return toast('未连接', 'err');
    call('shellWrite', this.sid, '\x15' + text);
    this.line = text;
    this.unknown = false;
    this.term.focus();
  }

  private async openPicker() {
    // ${dir} defaults to the shell's current directory; other variables still ask.
    const cmd = await pickCommand(['linux', 'docker', 'k8s', 'k3s', 'tcpdump', 'kafka', 'zk'], this.cwd ? { dir: this.cwd } : {}, 'shell');
    if (cmd) this.type(cmd);
  }

  private async showHistory() {
    const items = await call<any[]>('history', this.conn.id);
    const list = h('div', { style: { maxHeight: '60vh', overflow: 'auto' } },
      items.length ? items.map((it) => h('div', { class: 'cmd-card', style: { cursor: 'pointer' }, onclick: () => { this.type(it.text); (document.querySelector('.mask') as HTMLElement)?.remove(); } },
        h('div', { class: 't' }, h('span', { class: 'd', style: { fontSize: '11.5px' } }, fmtTime(it.at)), it.blocked && h('span', { class: 'chip ro' }, '已拦截')),
        h('code', null, it.text))) : h('div', { class: 'd' }, '暂无历史'));
    modal('历史命令 · ' + this.conn.name, list, [{ label: '关闭' }], 640);
  }

  // ---------- SFTP ----------
  private async cd(dir: string) {
    if (!this.sid) return;
    try {
      const abs = await call<string>('sftpRealpath', this.sid, dir || '/');
      const items = await call<FileEntry[]>('sftpList', this.sid, abs);
      this.pathInput.value = abs;
      this.renderFiles(abs, items);
    } catch (e: any) {
      clear(this.files, h('div', { class: 'd', style: { padding: '16px' } }, e.message));
    }
  }

  private renderFiles(dir: string, items: FileEntry[]) {
    const ro = this.conn.readOnly;
    // Design (2026-11-30): plain rows of icon / name / size, actions on hover. 修改时间 and 权限 moved
    // into the row tooltip so they are still one hover away. A ".." row goes up one level.
    const up = dir !== '/' ? h('div', { class: 'frow dir', role: 'listitem', title: '上级目录（双击）', ondblclick: () => { this.follow = false; this.cd(posix.dirname(dir)); } },
      h('span', { class: 'fi' }, icon('folder')), h('span', { class: 'fn' }, '..'), h('span', { class: 'fs' })) : null;
    clear(this.files, h('div', { class: 'flist', role: 'list' }, up,
      items.map((f) => {
        const p = posix.join(dir, f.name);
        const tip = [f.name, f.dir ? '' : fmtBytes(f.size), `修改时间 ${fmtTime(f.mtime)}`, `权限 ${f.mode}`, f.dir ? '双击进入' : '双击用本地编辑器打开，保存后自动传回服务器'].filter(Boolean).join('\n');
        return h('div', { class: `frow${f.dir ? ' dir' : ''}`, role: 'listitem', title: tip, 'data-f': f.name,
          ondblclick: () => (f.dir || f.link ? (this.follow = false, this.cd(p)) : this.editRemote(p, f.size)) },
          h('span', { class: 'fi' }, icon(f.dir ? 'folder' : f.link ? 'link' : 'file')),
          h('span', { class: 'fn' }, f.name),
          h('span', { class: 'fs' }, f.dir ? '' : fmtBytes(f.size)),
          h('span', { class: 'fa' },
            barIcon('download', f.dir ? '下载整个文件夹' : `下载 ${f.name}`, () => (f.dir ? this.downloadFolder(p) : this.download(p, f.size))),
            !ro && !f.dir && barIcon('edit', `在本地编辑 ${f.name}`, () => this.editRemote(p, f.size)),
            !ro && barIcon('more', '更多', () => undefined),
            !ro && h('button', { type: 'button', class: 'ibtn dan', title: `删除 ${f.name}`, 'aria-label': `删除 ${f.name}`, onclick: () => this.remove(p, f.dir) }, icon('trash'))),
        );
      })));
    // 重命名 lives in the row's 更多 menu and in the right-click menu.
    for (const row of this.files.querySelectorAll<HTMLElement>('.frow[data-f]')) {
      const name = row.dataset.f!;
      const p = posix.join(dir, name);
      const menu = (x: number, y: number) => contextMenu(x, y, [
        { label: '重命名…', disabled: ro, act: () => this.rename(p, name) },
        { label: '复制路径', act: () => navigator.clipboard.writeText(p).then(() => toast('已复制路径', 'ok')) },
      ]);
      row.addEventListener('contextmenu', (e) => { e.preventDefault(); menu(e.clientX, e.clientY); });
      const more = row.querySelector<HTMLElement>('.fa .ibtn[title="更多"]');
      if (more) more.onclick = (e) => { e.stopPropagation(); const r = more.getBoundingClientRect(); menu(r.right - 140, r.bottom + 2); };
    }
  }

  private setupDrop() {
    const el = this.files;
    el.addEventListener('dragover', (e) => { e.preventDefault(); el.classList.add('drag'); });
    el.addEventListener('dragleave', () => el.classList.remove('drag'));
    el.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation(); // an upload, not a project-pack import
      el.classList.remove('drag');
      const paths = [...(e.dataTransfer?.files ?? [])].map((f) => window.sd.pathOf(f)).filter(Boolean);
      for (const p of paths) this.upload(p);
    });
  }

  private async pickUpload() {
    for (const p of await window.sd.dlg.openFiles()) this.upload(p);
  }

  /** Open a remote file in the local default editor; saves are uploaded back automatically. */
  private async editRemote(remote: string, size: number) {
    if (!this.sid) return toast('未连接', 'err');
    if (size > 20 * 1024 * 1024) return toast('文件超过 20 MB，请下载后再编辑', 'err');
    try {
      await call('editOpen', this.sid, remote);
      toast(`已在本地打开 ${remote.split('/').pop()}，保存后会自动上传${this.conn.readOnly ? '（只读连接：修改不会上传）' : ''}`, this.conn.readOnly ? 'err' : 'ok');
    } catch (e: any) {
      toast(`无法打开：${e.message}`, 'err');
    }
  }

  private async pickUploadFolder() {
    const dir = await window.sd.dlg.saveDir();
    if (dir) this.upload(dir);
  }

  private async downloadFolder(remote: string) {
    if (!this.sid) return;
    this.downloadDir ??= (await window.sd.dlg.saveDir()) ?? undefined;
    if (!this.downloadDir) return;
    const name = remote.split('/').filter(Boolean).pop() ?? 'root';
    const id = this.addJob(`${name}/ → ${this.downloadDir}`, 'down');
    try {
      const out = await call<string>('sftpDownloadTree', this.sid, remote, this.downloadDir, id);
      this.finishJob(id, true, '完成');
      toast(`已下载文件夹 ${name} 到 ${out}`, 'ok');
    } catch (e: any) {
      this.finishJob(id, false, '失败');
      toast(`下载失败：${e.message}`, 'err');
    }
  }

  private addJob(label: string, dir: 'up' | 'down') {
    const id = Math.random().toString(36).slice(2);
    const bar = h('i', { style: { width: '0%', background: dir === 'up' ? 'var(--accent)' : 'var(--blue)' } });
    const txt = h('span', { class: 'd' }, '等待中');
    const row = h('div', { class: 'xf-row', title: label },
      h('span', { class: 'xf-top' }, h('span', { class: `xf-ic ${dir === 'up' ? 'g' : 'b'}` }, icon(dir === 'up' ? 'upload' : 'download')), h('span', { class: 'xf-nm' }, label), txt,
        h('button', { type: 'button', class: 'ibtn xf-x', title: '从列表移除', 'aria-label': '从列表移除', onclick: () => { row.remove(); this.jobs.delete(id); this.queue.hidden = !this.queue.children.length; } }, icon('x'))),
      h('span', { class: 'xf-bar' }, bar));
    this.queue.prepend(row);
    this.queue.hidden = false;
    // Keep the last 5 transfers.
    while (this.queue.children.length > 5) this.queue.lastElementChild!.remove();
    this.jobs.set(id, { row, bar, txt });
    return id;
  }

  private progress(job: string, done: number, total: number, tree?: TreeProgress) {
    const j = this.jobs.get(job);
    if (!j) return;
    const pct = total ? Math.floor((done / total) * 100) : tree && tree.totalFiles ? Math.floor((tree.files / tree.totalFiles) * 100) : 0;
    j.bar.style.width = `${pct}%`;
    // Folders show "files done / total"; single files show percent and size.
    j.txt.textContent = tree && tree.totalFiles > 1 ? `${tree.files} / ${tree.totalFiles} 个 · ${fmtBytes(total)}` : `${pct}% · ${fmtBytes(total)}`;
    if (tree?.current) j.row.title = tree.current;
  }

  private finishJob(id: string, ok: boolean, msg: string) {
    const j = this.jobs.get(id);
    if (!j) return;
    if (ok) j.bar.style.width = '100%';
    else j.bar.style.background = 'var(--red)';
    j.txt.textContent = msg;
    j.txt.className = ok ? 'g' : 'r';
  }

  private async upload(local: string) {
    if (!this.sid) return toast('未连接', 'err');
    const dir = this.pathInput.value;
    const name = local.split(/[\\/]/).pop()!;
    const id = this.addJob(`${name} → ${this.conn.name}:${dir}`, 'up');
    try {
      await call('sftpUploadTree', this.sid, local, dir, id);
      this.finishJob(id, true, '完成');
      this.cd(dir);
    } catch (e: any) {
      this.finishJob(id, false, '失败');
      toast(`上传失败：${e.message}`, 'err');
    }
  }

  private downloadDir?: string;
  private async download(remote: string, size: number) {
    if (!this.sid) return;
    this.downloadDir ??= (await window.sd.dlg.saveDir()) ?? undefined;
    if (!this.downloadDir) return;
    const name = remote.split('/').pop()!;
    const local = `${this.downloadDir}\\${name}`;
    const id = this.addJob(`${name} → ${local}`, 'down');
    try {
      await call('sftpDownload', this.sid, remote, local, id);
      this.finishJob(id, true, '完成');
      toast(`已下载 ${name} (${fmtBytes(size)})`, 'ok');
    } catch (e: any) {
      this.finishJob(id, false, '失败');
      toast(`下载失败：${e.message}`, 'err');
    }
  }

  private async mkdir() {
    if (!this.sid) return;
    const input = h('input', { class: 'in' }) as HTMLInputElement;
    const name = await modal<string>('新建目录', input, [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => input.value.trim() || undefined }]);
    if (!name) return;
    try {
      await call('sftpMkdir', this.sid, posix.join(this.pathInput.value, name));
      this.cd(this.pathInput.value);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async rename(p: string, old: string) {
    if (!this.sid) return;
    const input = h('input', { class: 'in', value: old }) as HTMLInputElement;
    const name = await modal<string>('重命名', input, [{ label: '取消' }, { label: '确定', kind: 'pri', act: () => input.value.trim() || undefined }]);
    if (!name || name === old) return;
    try {
      await call('sftpRename', this.sid, p, posix.join(posix.dirname(p), name));
      this.cd(this.pathInput.value);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  private async remove(p: string, dir: boolean) {
    if (!this.sid) return;
    try {
      const r = await guarded(this.conn.name, `删除 ${p}`, (confirm) => call('sftpRemove', this.sid, p, dir, confirm));
      if (r !== undefined || !this.conn.confirmDanger) this.cd(this.pathInput.value);
    } catch (e: any) {
      toast(e.message, 'err');
    }
  }

  dispose() {
    this.disposed = true;
    clearTimeout(this.retryTimer);
    this.monitor?.dispose();
    for (const f of this.off) f();
    this.ro?.disconnect();
    if (this.sid) call('closeSession', this.sid);
    this.stopLog();
    this.term.dispose();
  }
}
