"""One-off patch: session logging + reconnect-aware log handling in the SSH tab."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:80]!r}')
    s = s.replace(old, new, 1)


# The close handler wrote to a non-existent this.log; logging lives in main now.
rep("      this.log?.write('\\n[连接已断开]\\n');\n", "")

# Reconnect success: no renderer-side log write needed (main notes it on logMove).
rep("""        this.term.write('\\x1b[32m[已重新连接]\\x1b[0m\\r\\n');
        this.log?.write('\\n[已重新连接]\\n');""",
    """        this.term.write('\\x1b[32m[已重新连接]\\x1b[0m\\r\\n');""")

# After a successful open, carry an existing log over, or start one if auto-logging.
rep("""      this.sid = r.sid;
      this.retries = 0;
      this.onTitle?.('ok');""",
    """      const prevSid = this.loggedSid;
      this.sid = r.sid;
      this.retries = 0;
      this.onTitle?.('ok');
      if (prevSid) {
        await call('logMove', prevSid, r.sid);
        this.loggedSid = r.sid;
      } else if (settings().autoLog) {
        await this.startLog(true);
      }""")

# Toolbar button.
rep("""      h('button', { onclick: () => this.toggleSftp(), title: '显示/隐藏文件面板' }, '⇆ 文件'),""",
    """      h('button', { onclick: () => this.toggleSftp(), title: '显示/隐藏文件面板' }, '⇆ 文件'),
      this.logBtn,""")

# Field declarations next to the other ones.
rep("""  private search: SearchAddon;""",
    """  private search: SearchAddon;
  /** Session id whose output is being logged (survives reconnects via logMove). */
  private loggedSid?: string;
  private logFile?: string;
  private logBtn = h('button', { title: '把终端输出保存到日志文件' }, '● 录制') as HTMLButtonElement;""")

# Methods: start/stop/open log.
rep("""  toggleSftp() {""",
    """  private paintLogBtn() {
    this.logBtn.textContent = this.loggedSid ? '■ 停止录制' : '● 录制';
    this.logBtn.style.color = this.loggedSid ? 'var(--red)' : '';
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

  toggleSftp() {""")

# Wire the button click after construction of tools (logBtn is a field, so set handler in ctor tail).
rep("""    this.off.push(window.sd.on('transfer:progress',""",
    """    this.logBtn.onclick = () => (this.loggedSid ? this.stopLog() : this.startLog());
    this.off.push(window.sd.on('transfer:progress',""")

p.write_text(s, encoding='utf-8')
print('patched')
