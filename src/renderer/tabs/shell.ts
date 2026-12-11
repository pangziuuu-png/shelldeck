import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { h, clear, call, toast, fmtBytes, fmtTime, guarded, confirmDanger, modal, contextMenu, type MenuItem } from '../util';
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
import { viewEntries, octal, parseOctal, bitsOf, permOf, pushHistory, shq, validName, type ViewOpts, type SortKey } from '../../main/sftpview';

/** Right-hand panel of an SSH tab. */
type SideKind = 'files' | 'monitor' | 'probe';
const SIDES: [SideKind, string][] = [['files', '文件'], ['monitor', '监控'], ['probe', '探测']];

/** Set by main.ts: open the toolbox 网络探测 tool with this prefill (avoids a circular import). */
let probeOpener: ((p: NetProbeOpts) => void) | undefined;
export function setProbeOpener(f: (p: NetProbeOpts) => void) { probeOpener = f; }
/** 「记到备忘录」 from a terminal selection; set by main.ts. */
let noteOpener: ((connId: string, sel: string) => void) | undefined;
export function setNoteOpener(f: (connId: string, sel: string) => void) { noteOpener = f; }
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

interface FileEntry { name: string; dir: boolean; link: boolean; size: number; mtime: number; mode: string; perm?: number; owner?: string; group?: string }
/** File panel view settings, remembered on this machine (user request 2026-12-10, MobaXterm-like). */
const FV_KEY = 'sd.sftp.view';
const fvLoad = (): ViewOpts => { try { const v = JSON.parse(localStorage.getItem(FV_KEY) ?? '{}'); return { sort: v.sort ?? 'name', desc: !!v.desc, hidden: !!v.hidden, filter: '' }; } catch { return { sort: 'name', desc: false, hidden: false, filter: '' }; } };
const fvSave = (v: ViewOpts) => localStorage.setItem(FV_KEY, JSON.stringify({ sort: v.sort, desc: v.desc, hidden: v.hidden }));
const HIST_KEY = (connId: string) => `sd.sftp.hist.${connId}`;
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
  /** File panel: current listing, view settings, selection (names in the current dir). */
  private fList: FileEntry[] = [];
  private fView: ViewOpts = fvLoad();
  private fSel = new Set<string>();
  private fAnchor?: string;
  private fFilter!: HTMLInputElement;
  private fFollowCb!: HTMLInputElement;
  private followBtn?: HTMLElement;
  private histEl?: HTMLElement;
  /** The login directory (SFTP view of ~), from openSession. */
  private home?: string;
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
    // Drag a file / folder from the file panel onto the terminal: its path is typed at the prompt (MobaXterm-like).
    termBox.addEventListener('dragover', (e) => { if (e.dataTransfer?.types.includes('text/x-sd-path')) { e.preventDefault(); termBox.classList.add('drop-path'); } });
    termBox.addEventListener('dragleave', () => termBox.classList.remove('drop-path'));
    termBox.addEventListener('drop', (e) => {
      const p = e.dataTransfer?.getData('text/x-sd-path');
      termBox.classList.remove('drop-path');
      if (!p) return;
      e.preventDefault(); e.stopPropagation();
      this.typePath(p);
    });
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

    // Path box with a list of recent folders (per connection) and quick spots: / · 家目录 · 终端当前目录.
    this.pathInput = h('input', { class: 'in mono', list: `sftp-hist-${conn.id}`, spellcheck: false, title: '回车进入；下拉选最近去过的目录',
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter') { this.setFollow(false); this.cd(this.pathInput.value); } } }) as HTMLInputElement;
    this.files = h('div', { class: 'list', tabindex: '0' });
    this.files.addEventListener('keydown', (e) => this.fileKey(e));
    this.setupDrop();
    // 跟随终端目录, as a labelled checkbox at the bottom like MobaXterm's "Follow terminal folder".
    this.fFollowCb = h('input', { type: 'checkbox', checked: this.follow, onchange: () => { this.setFollow(this.fFollowCb.checked); if (this.follow) this.cd(this.cwd); } }) as HTMLInputElement;
    this.fFilter = h('input', { class: 'in sftp-filter', placeholder: '筛选文件名…', spellcheck: false, oninput: () => { this.fView.filter = this.fFilter.value; this.paintFiles(); },
      onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { this.fFilter.value = ''; this.fView.filter = ''; this.paintFiles(); this.files.focus(); } else if (e.key === 'ArrowDown') { e.preventDefault(); this.files.focus(); this.moveSel(1, false); } } }) as HTMLInputElement;
    const hiddenBtn = barIcon('eye', '显示隐藏文件（. 开头）', () => { this.fView.hidden = !this.fView.hidden; fvSave(this.fView); hiddenBtn.setAttribute('aria-pressed', String(this.fView.hidden)); this.paintFiles(); }, this.fView.hidden);
    const ro = conn.readOnly;
    const followBtn = barIcon('link', '跟随终端目录', () => { this.setFollow(!this.follow); if (this.follow) this.cd(this.cwd); }, this.follow);
    this.followBtn = followBtn;

    // Right-hand panel: 文件 (SFTP), 监控 or 探测, switched by one tab strip across its top
    // (2026-11-30 redesign; was a segmented control repeated in each panel's header).
    const sideTabs = h('div', { class: 'subtabs side-tabs', role: 'tablist', 'aria-label': '侧栏' },
      SIDES.map(([k, l]) => h('button', { type: 'button', role: 'tab', 'data-side': k, 'aria-selected': String(this.side === k), onclick: () => this.setSide(k) }, l)));
    const histList = h('datalist', { id: `sftp-hist-${conn.id}` });
    this.histEl = histList;
    const quick = (label: string, title: string, go: () => string) => h('button', { type: 'button', class: 'sftp-quick', title, onclick: () => { this.setFollow(false); this.cd(go()); } }, label);
    const dis = (b: HTMLElement) => { if (ro) { (b as HTMLButtonElement).disabled = true; b.title += '（只读连接）'; } return b; };
    const sftp = h('div', { class: 'sftp sftp-files' },
      h('div', { class: 'sftp-path' }, barIcon('up', '上一级（Backspace）', () => { this.setFollow(false); this.cd(posix.dirname(this.pathInput.value)); }), this.pathInput, histList),
      h('div', { class: 'sftp-quicks' },
        quick('/', '根目录', () => '/'), quick('~', '家目录', () => this.home ?? '~'), quick('终端目录', '跳到终端当前所在的目录', () => this.cwd)),
      h('div', { class: 'sftp-acts' },
        dis(barIcon('upload', '上传文件（也可以把文件拖进列表）', () => this.pickUpload())),
        dis(barIcon('folder', '上传文件夹', () => this.pickUploadFolder())),
        barIcon('download', '下载选中的', () => this.downloadSelected()),
        h('span', { class: 'vsep' }),
        dis(barIcon('plus', '新建目录', () => this.mkdir())),
        dis(barIcon('file', '新建文件', () => this.newFile())),
        dis(barIcon('trash', '删除选中的（Delete）', () => this.removeSelected())),
        h('span', { class: 'vsep' }),
        hiddenBtn,
        h('span', { class: 'grow' }),
        barIcon('refresh', '刷新（F5）', () => this.cd(this.pathInput.value))),
      this.fFilter,
      this.files,
      h('label', { class: 'sftp-follow' }, this.fFollowCb, ' 跟随终端目录', h('span', { class: 'd' }, '（cd 之后文件列表跟着换）')),
      this.queue,
    );
    void followBtn;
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
    split(row, left, slot, { axis: 'x', key: 'shell.sftp', sized: 'b', def: 500, min: 240, max: () => Math.max(260, row.clientWidth - 320) });
    // Side panel starts closed (user request 2026-12-10): the terminal gets the whole width until
    // the user opens 文件 / 监控 / 探测 with the panel button.
    this.el = h('div', { class: 'pane term-pane2 conn no-sftp' }, this.bar, roBar(conn), row);
    this.sideBtn?.setAttribute('aria-pressed', 'false');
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
        noteOpener && { label: '记到备忘录…', disabled: !sel, hint: sel ? undefined : '先选中一段输出', act: () => noteOpener!(this.conn.id, sel) },
      ].filter(Boolean) as MenuItem[]);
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
      this.home = r.home;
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
    if (side === 'files' && this.panelOpen && this.sid && !this.files.querySelector('.flist')) this.cd(this.follow ? this.cwd : this.pathInput.value || this.cwd);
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
    const open = !this.el.classList.contains('no-sftp');
    this.sideBtn?.setAttribute('aria-pressed', String(open));
    // The list isn't loaded while the panel is closed; load it the first time it opens.
    if (open && this.side === 'files' && this.sid && !this.files.querySelector('.flist')) this.cd(this.follow ? this.cwd : this.pathInput.value || this.cwd);
    this.monitor?.kick();
    requestAnimationFrame(() => this.resize());
  }
  private get panelOpen() { return !this.el?.classList.contains('no-sftp'); }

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
    // Panel closed: remember where to go, don't list (no SFTP traffic for a hidden panel).
    // toggleSftp() lists it when the panel opens.
    if (!this.panelOpen || this.side !== 'files') { this.pathInput.value = dir || this.pathInput.value; clear(this.files); return; }
    try {
      const abs = await call<string>('sftpRealpath', this.sid, dir || '/');
      const items = await call<FileEntry[]>('sftpList', this.sid, abs);
      const changed = abs !== this.pathInput.value;
      this.pathInput.value = abs;
      this.fList = items;
      if (changed) { this.fSel.clear(); this.fAnchor = undefined; this.fFilter.value = ''; this.fView.filter = ''; }
      this.rememberDir(abs);
      this.paintFiles();
    } catch (e: any) {
      clear(this.files, h('div', { class: 'd', style: { padding: '16px' } }, e.message));
    }
  }

  // ---------- file panel (user request 2026-12-10, like MobaXterm) ----------
  private setFollow(on: boolean) {
    this.follow = on;
    if (this.fFollowCb) this.fFollowCb.checked = on;
    this.followBtn?.setAttribute('aria-pressed', String(on));
  }

  /** Recent folders of this connection, for the path box's drop-down. */
  private rememberDir(dir: string) {
    const key = HIST_KEY(this.conn.id);
    let list: string[] = [];
    try { list = JSON.parse(localStorage.getItem(key) ?? '[]'); } catch { /* ignore */ }
    list = pushHistory(list, dir);
    localStorage.setItem(key, JSON.stringify(list));
    if (this.histEl) clear(this.histEl, list.map((d) => h('option', { value: d })));
  }

  private get dir() { return this.pathInput.value || '/'; }
  private shownFiles() { return viewEntries(this.fList, this.fView) as FileEntry[]; }

  /** Draw the column header and the rows from the current listing, view settings and selection. */
  private paintFiles() {
    const dir = this.dir;
    const ro = this.conn.readOnly;
    const rows = this.shownFiles();
    // Narrow panel: hide 修改时间 / 权限 / 所有者 (sizes stay). Class on the list so CSS decides.
    const col = (k: SortKey, label: string, cls: string) => h('span', { class: `fh ${cls} ${this.fView.sort === k ? 'on' : ''}`, title: `按${label}排序`,
      onclick: () => { if (this.fView.sort === k) this.fView.desc = !this.fView.desc; else { this.fView.sort = k; this.fView.desc = k === 'mtime' || k === 'size'; } fvSave(this.fView); this.paintFiles(); } },
      label, this.fView.sort === k && h('i', { class: `arr ${this.fView.desc ? 'desc' : ''}` }, icon('up')));
    const head = h('div', { class: 'fhead' }, h('span', { class: 'fi' }), col('name', '名称', 'fn'), col('size', '大小', 'fs'), col('mtime', '修改时间', 'ft'), col('perm', '权限', 'fp'), col('owner', '所有者', 'fo'));
    const up = dir !== '/' ? h('div', { class: 'frow dir up', role: 'listitem', title: '上一级（双击或 Backspace）', ondblclick: () => { this.setFollow(false); this.cd(posix.dirname(dir)); } },
      h('span', { class: 'fi' }, icon('up')), h('span', { class: 'fn' }, '..'), h('span', { class: 'fs' }), h('span', { class: 'ft' }), h('span', { class: 'fp' }), h('span', { class: 'fo' })) : null;
    const total = this.fList.filter((f) => this.fView.hidden || !f.name.startsWith('.')).length;
    clear(this.files, head, h('div', { class: 'flist', role: 'list' }, up,
      rows.map((f) => {
        const p = posix.join(dir, f.name);
        const sel = this.fSel.has(f.name);
        const row = h('div', { class: `frow${f.dir ? ' dir' : ''}${sel ? ' sel' : ''}${f.name.startsWith('.') ? ' hid' : ''}`, role: 'listitem', 'aria-selected': String(sel), 'data-f': f.name, draggable: 'true',
          title: `${f.name}\n${f.dir ? '双击进入' : '双击用本地编辑器打开，保存后自动传回服务器'}\n拖到终端里输入路径；右键更多`,
          onclick: (e: MouseEvent) => this.clickRow(f.name, e),
          ondblclick: () => this.openEntry(f),
          onauxclick: (e: MouseEvent) => { if (e.button === 1) { e.preventDefault(); this.typePath(p); } },
          oncontextmenu: (e: MouseEvent) => { e.preventDefault(); if (!this.fSel.has(f.name)) { this.fSel = new Set([f.name]); this.fAnchor = f.name; this.markSel(); } this.fileMenu(f, e.clientX, e.clientY); },
          ondragstart: (e: DragEvent) => { e.dataTransfer?.setData('text/x-sd-path', p); e.dataTransfer?.setData('text/plain', p); } },
          h('span', { class: 'fi' }, icon(f.dir ? 'folder' : f.link ? 'link' : 'file')),
          h('span', { class: 'fn' }, f.name),
          h('span', { class: 'fs' }, f.dir ? '' : fmtBytes(f.size)),
          h('span', { class: 'ft' }, fmtTime(f.mtime)),
          h('span', { class: 'fp mono', title: f.perm !== undefined ? octal(f.perm) : '' }, f.mode),
          h('span', { class: 'fo' }, f.owner ? `${f.owner}${f.group && f.group !== f.owner ? ':' + f.group : ''}` : ''),
          h('span', { class: 'fa' },
            barIcon('download', f.dir ? '下载整个文件夹' : `下载 ${f.name}`, () => (f.dir ? this.downloadFolder(p) : this.download(p, f.size))),
            !ro && !f.dir && barIcon('edit', `在本地编辑 ${f.name}`, () => this.editRemote(p, f.size)),
            barIcon('more', '更多', () => undefined)));
        const more = row.querySelector<HTMLElement>('.fa .ibtn[title="更多"]')!;
        more.onclick = (e) => { e.stopPropagation(); if (!this.fSel.has(f.name)) { this.fSel = new Set([f.name]); this.markSel(); } const r = more.getBoundingClientRect(); this.fileMenu(f, r.right - 190, r.bottom + 2); };
        return row;
      }),
      !rows.length && h('div', { class: 'd fempty' }, this.fView.filter ? `没有名字含「${this.fView.filter}」的文件` : total < this.fList.length ? '只有隐藏文件（点工具栏的「显示隐藏文件」）' : '空目录')),
      h('div', { class: 'fstat d' }, this.fSel.size > 1 ? `已选 ${this.fSel.size} 项` : `${rows.length} 项${this.fList.length - total ? ` · ${this.fList.length - total} 个隐藏` : ''}`));
    void ro;
  }

  private markSel() {
    for (const r of this.files.querySelectorAll<HTMLElement>('.frow[data-f]')) {
      const on = this.fSel.has(r.dataset.f!);
      r.classList.toggle('sel', on);
      r.setAttribute('aria-selected', String(on));
    }
    const st = this.files.querySelector('.fstat');
    if (st) st.textContent = this.fSel.size > 1 ? `已选 ${this.fSel.size} 项` : `${this.shownFiles().length} 项`;
  }

  /** Click / Ctrl+click / Shift+click selection, like a file manager. */
  private clickRow(name: string, e: MouseEvent) {
    this.files.focus();
    if (e.shiftKey && this.fAnchor) {
      const names = this.shownFiles().map((f) => f.name);
      const [a, b] = [names.indexOf(this.fAnchor), names.indexOf(name)].sort((x, y) => x - y);
      if (a >= 0) this.fSel = new Set(names.slice(a, b + 1));
    } else if (e.ctrlKey || e.metaKey) {
      if (this.fSel.has(name)) this.fSel.delete(name); else this.fSel.add(name);
      this.fAnchor = name;
    } else { this.fSel = new Set([name]); this.fAnchor = name; }
    this.markSel();
  }

  private moveSel(d: number, extend: boolean) {
    const names = this.shownFiles().map((f) => f.name);
    if (!names.length) return;
    const cur = this.fAnchor ? names.indexOf(this.fAnchor) : -1;
    const next = Math.max(0, Math.min(names.length - 1, cur < 0 ? (d > 0 ? 0 : names.length - 1) : cur + d));
    if (extend) this.fSel.add(names[next]); else this.fSel = new Set([names[next]]);
    this.fAnchor = names[next];
    this.markSel();
    this.files.querySelector<HTMLElement>(`.frow[data-f="${CSS.escape(names[next])}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  /** Keyboard in the list: ↑↓ select (Shift extends), Enter open, Backspace up, F2 rename, Delete, F5, Ctrl+A. */
  private fileKey(e: KeyboardEvent) {
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const sel = this.selectedEntries();
    const one = sel.length === 1 ? sel[0] : undefined;
    if (e.key === 'ArrowDown') { e.preventDefault(); this.moveSel(1, e.shiftKey); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); this.moveSel(-1, e.shiftKey); }
    else if (e.key === 'Enter' && one) { e.preventDefault(); this.openEntry(one); }
    else if (e.key === 'Backspace') { e.preventDefault(); this.setFollow(false); this.cd(posix.dirname(this.dir)); }
    else if (e.key === 'F2' && one && !this.conn.readOnly) { e.preventDefault(); this.rename(posix.join(this.dir, one.name), one.name); }
    else if (e.key === 'Delete' && sel.length && !this.conn.readOnly) { e.preventDefault(); this.removeSelected(); }
    else if (e.key === 'F5') { e.preventDefault(); this.cd(this.dir); }
    else if (e.key.toLowerCase() === 'a' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); this.fSel = new Set(this.shownFiles().map((f) => f.name)); this.markSel(); }
    else if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) { this.fFilter.focus(); /* the char goes into the filter box */ }
  }

  private selectedEntries(): FileEntry[] { return this.shownFiles().filter((f) => this.fSel.has(f.name)); }

  private openEntry(f: FileEntry) {
    const p = posix.join(this.dir, f.name);
    if (f.dir || f.link) { this.setFollow(false); this.cd(p); }
    else this.editRemote(p, f.size);
  }

  /** Type a path at the shell prompt (quoted), without pressing Enter. */
  private typePath(p: string) {
    if (!this.sid) return;
    call('shellWrite', this.sid, shq(p) + ' ');
    this.term.focus();
  }
  /** Run a command line in the terminal (user sees it; same as typing it and pressing Enter). */
  private runInTerm(cmd: string) {
    if (!this.sid) return;
    call('shellWrite', this.sid, cmd + '\r');
    this.term.focus();
  }

  /** Right-click / ⋯ menu, MobaXterm-like. Several selected: the batch actions only. */
  private fileMenu(f: FileEntry, x: number, y: number) {
    const ro = this.conn.readOnly;
    const sel = this.selectedEntries();
    const p = posix.join(this.dir, f.name);
    const roHint = ro ? '只读连接' : undefined;
    if (sel.length > 1) {
      return contextMenu(x, y, [
        { label: `⬇ 下载这 ${sel.length} 项`, act: () => this.downloadSelected() },
        { label: '复制这些路径', act: () => navigator.clipboard.writeText(sel.map((s) => posix.join(this.dir, s.name)).join('\n')).then(() => toast('已复制路径', 'ok')) },
        { label: '把这些路径输入到终端', act: () => this.typePath(sel.map((s) => posix.join(this.dir, s.name)).join(' ')) },
        '-',
        ro ? { label: `🗑 删除这 ${sel.length} 项`, disabled: true, hint: roHint } : { label: `🗑 删除这 ${sel.length} 项…`, danger: true, act: () => this.removeSelected() },
      ]);
    }
    contextMenu(x, y, [
      { label: f.dir ? '📂 进入' : '📝 在本地编辑', act: () => this.openEntry(f) },
      { label: f.dir ? '⬇ 下载整个文件夹' : '⬇ 下载', act: () => (f.dir ? this.downloadFolder(p) : this.download(p, f.size)) },
      '-',
      { label: '⌨ 把路径输入到终端', hint: '中键单击', act: () => this.typePath(p) },
      f.dir ? { label: '↪ 在终端里 cd 到这里', act: () => this.runInTerm(`cd ${shq(p)}`) } : { label: '▤ 在终端里 tail -f', act: () => this.runInTerm(`tail -f -n 200 ${shq(p)}`) },
      { label: '⧉ 复制路径', act: () => navigator.clipboard.writeText(p).then(() => toast('已复制路径', 'ok')) },
      '-',
      ro ? { label: '✎ 重命名', disabled: true, hint: roHint } : { label: '✎ 重命名…', hint: 'F2', act: () => this.rename(p, f.name) },
      ro ? { label: '🔐 修改权限', disabled: true, hint: roHint } : { label: '🔐 修改权限…', act: () => this.chmodDialog(f) },
      { label: 'ⓘ 属性', act: () => this.propsDialog(f) },
      '-',
      ro ? { label: '🗑 删除', disabled: true, hint: roHint } : { label: '🗑 删除…', hint: 'Delete', danger: true, act: () => this.remove(p, f.dir) },
    ]);
  }

  private async chmodDialog(f: FileEntry) {
    if (!this.sid) return;
    const p = posix.join(this.dir, f.name);
    const start = f.perm ?? 0o644;
    const bits = bitsOf(start);
    // 2026-12-10 redesign (user: the table looked broken): one row per role, three toggle pills
    // 读 / 写 / 执行, the octal and the resulting rwx string shown live, plus common presets.
    const oct = h('input', { class: 'in mono cm-oct', value: octal(start), spellcheck: false, maxlength: 4 }) as HTMLInputElement;
    const result = h('span', { class: 'cm-res mono' });
    const rows = h('div', { class: 'cm-rows' });
    const typeCh = f.dir ? 'd' : f.link ? 'l' : '-';
    const rwx = (n: number) => [6, 3, 0].map((s) => ['r', 'w', 'x'].map((c, k) => ((n >> s) & (4 >> k) ? c : '-')).join('')).join('');
    const sync = () => { const n = permOf(bits, start); oct.value = octal(n); result.textContent = `${typeCh}${rwx(n)}`; oct.classList.remove('bad'); };
    const draw = () => clear(rows, ['所有者', '所属组', '其他人'].map((who, i) => h('div', { class: 'cm-row' },
      h('span', { class: 'cm-who' }, who, h('small', null, i === 0 ? f.owner ?? '' : i === 1 ? f.group ?? '' : '')),
      h('span', { class: 'cm-pills' }, ['读', '写', '执行'].map((label, j) => h('button', { type: 'button', class: `cm-pill ${bits[i][j] ? 'on' : ''}`, 'aria-pressed': String(bits[i][j]),
        onclick: () => { bits[i][j] = !bits[i][j]; sync(); draw(); } }, h('i', null, ['r', 'w', 'x'][j]), label))))));
    const setAll = (n: number) => { const b = bitsOf(n); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) bits[i][j] = b[i][j]; sync(); draw(); };
    oct.addEventListener('input', () => { const v = parseOctal(oct.value); oct.classList.toggle('bad', v === null && oct.value.trim() !== ''); if (v !== null) { const b = bitsOf(v); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) bits[i][j] = b[i][j]; result.textContent = `${typeCh}${rwx(v)}`; draw(); } });
    sync(); draw();
    const presets: [string, number, string][] = f.dir
      ? [['755', 0o755, '常用：自己可写，别人可进入'], ['750', 0o750, '组内可进入'], ['700', 0o700, '只有自己'], ['775', 0o775, '组内可写']]
      : [['644', 0o644, '常用：自己可写，别人只读'], ['600', 0o600, '只有自己（密钥、配置）'], ['755', 0o755, '脚本 / 可执行'], ['640', 0o640, '组内只读']];
    const body = h('div', { class: 'cm' },
      h('div', { class: 'cm-path mono', title: p }, h('span', { class: 'cm-ic' }, icon(f.dir ? 'folder' : 'file')), p),
      rows,
      h('div', { class: 'cm-foot' },
        h('label', null, '八进制', oct),
        h('span', { class: 'cm-arrow' }, '→'), result,
        h('span', { class: 'cm-was d' }, `原来 ${f.mode}`)),
      h('div', { class: 'cm-presets' }, h('span', { class: 'd' }, '常用'), presets.map(([t, n, tip]) => h('button', { type: 'button', class: 'cm-preset mono', title: tip, onclick: () => setAll(n) }, t))));
    const v = await modal<number>('修改权限', body, [{ label: '取消' }, { label: '应用', kind: 'pri', act: () => { const n = parseOctal(oct.value); if (n === null) throw new Error('八进制权限要 3 或 4 位，比如 755'); return n; } }], 460);
    if (v === undefined) return;
    try { await call('sftpChmod', this.sid, p, v); toast(`已改为 ${octal(v)}`, 'ok'); this.cd(this.dir); } catch (e: any) { toast(e.message, 'err'); }
  }

  private async propsDialog(f: FileEntry) {
    if (!this.sid) return;
    const p = posix.join(this.dir, f.name);
    const st = await call<{ size: number; mtime: number; atime: number; mode: number; uid: number; gid: number }>('sftpStat', this.sid, p).catch(() => undefined);
    const kv = (k: string, v: string) => [h('span', { class: 'd' }, k), h('span', { class: 'mono', style: { wordBreak: 'break-all' } }, v)];
    modal('属性', h('div', { class: 'props-kv' },
      kv('路径', p), kv('类型', f.dir ? '文件夹' : f.link ? '链接' : '文件'),
      !f.dir && kv('大小', `${fmtBytes(st?.size ?? f.size)}（${(st?.size ?? f.size).toLocaleString()} 字节）`),
      kv('修改时间', fmtTime(st?.mtime ?? f.mtime)), st && kv('访问时间', fmtTime(st.atime)),
      kv('权限', `${f.mode}  (${octal(st ? st.mode & 0o7777 : f.perm ?? 0)})`),
      kv('所有者', `${f.owner ?? st?.uid ?? ''}${st ? `（uid ${st.uid}）` : ''}`), kv('所属组', `${f.group ?? st?.gid ?? ''}${st ? `（gid ${st.gid}）` : ''}`)),
      [{ label: '关闭' }], 480);
  }

  private async newFile() {
    if (!this.sid) return;
    const input = h('input', { class: 'in', placeholder: '比如 app.conf' }) as HTMLInputElement;
    const name = await modal<string>('新建文件', input, [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => { const e = validName(input.value); if (e) throw new Error(e); return input.value.trim(); } }]);
    if (!name) return;
    try {
      await call('sftpTouch', this.sid, posix.join(this.dir, name));
      await this.cd(this.dir);
      this.fSel = new Set([name]); this.fAnchor = name; this.markSel();
    } catch (e: any) { toast(/exist|failure/i.test(e.message) ? `已经有「${name}」了` : e.message, 'err'); }
  }

  private async downloadSelected() {
    const sel = this.selectedEntries();
    if (!sel.length) return toast('先选中要下载的文件', 'info');
    for (const f of sel) { const p = posix.join(this.dir, f.name); if (f.dir) await this.downloadFolder(p); else await this.download(p, f.size); }
  }

  /** Batch delete: one confirmation listing what goes (danger confirmation still applies per item). */
  private async removeSelected() {
    const sel = this.selectedEntries();
    if (!sel.length || !this.sid) return;
    if (sel.length === 1) return this.remove(posix.join(this.dir, sel[0].name), sel[0].dir);
    const ok = await modal<boolean>(`删除 ${sel.length} 项`, h('div', null,
      h('div', null, `确定删除 ${this.dir} 下的这些？不可恢复。`),
      h('div', { class: 'mono d', style: { marginTop: '8px', maxHeight: '200px', overflow: 'auto', fontSize: '12px', lineHeight: '1.7' } }, sel.map((f) => h('div', null, f.dir ? `📁 ${f.name}/` : `· ${f.name}`)))),
      [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 460);
    if (!ok) return;
    // confirmDanger connections: type the connection name once for the whole batch.
    let confirm: string | undefined;
    if (this.conn.confirmDanger) { confirm = await confirmDanger(this.conn.name, `删除 ${sel.length} 项`, sel.map((f) => posix.join(this.dir, f.name)).join('\n')); if (confirm === undefined) return; }
    let done = 0;
    for (const f of sel) {
      try { await call('sftpRemove', this.sid, posix.join(this.dir, f.name), f.dir, confirm); done++; } catch (e: any) { toast(`${f.name}：${e.message}`, 'err'); }
    }
    toast(`已删除 ${done} 项`, done === sel.length ? 'ok' : 'err');
    this.fSel.clear();
    this.cd(this.dir);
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
    const name = await modal<string>('新建目录', input, [{ label: '取消' }, { label: '创建', kind: 'pri', act: () => { const e = validName(input.value); if (e) throw new Error(e); return input.value.trim(); } }]);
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
    const name = await modal<string>('重命名', input, [{ label: '取消' }, { label: '确定', kind: 'pri', act: () => { const e = validName(input.value); if (e) throw new Error(e); return input.value.trim(); } }]);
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
