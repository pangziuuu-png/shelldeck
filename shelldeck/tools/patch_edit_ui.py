"""One-off patch: double-click a remote file to edit it locally; show sync status."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:80]!r}')
    s = s.replace(old, new, 1)


# Double-click: dirs open, files edit locally. Download moves to the ⬇ button.
rep("""          ondblclick: () => (f.dir || f.link ? (this.follow = false, this.cd(p)) : this.download(p, f.size)),
          title: f.dir ? '双击进入' : '双击下载',""",
    """          ondblclick: () => (f.dir || f.link ? (this.follow = false, this.cd(p)) : this.editRemote(p, f.size)),
          title: f.dir ? '双击进入' : '双击用本地编辑器打开，保存后自动传回服务器',""")

rep("""  private async pickUploadFolder() {""",
    """  /** Open a remote file in the local default editor; saves are uploaded back automatically. */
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

  private async pickUploadFolder() {""")

# Listen for sync results.
rep("""    this.logBtn.onclick = () => (this.loggedSid ? this.stopLog() : this.startLog());""",
    """    this.logBtn.onclick = () => (this.loggedSid ? this.stopLog() : this.startLog());
    this.off.push(window.sd.on('edit:event', (ev: { type: string; remote: string; msg?: string }) => {
      const name = ev.remote.split('/').pop();
      if (ev.type === 'uploaded') {
        toast(`✓ 已保存到服务器：${ev.remote}`, 'ok');
        if (posix.dirname(ev.remote) === this.pathInput.value) this.cd(this.pathInput.value);
      } else if (ev.type === 'error') {
        toast(`✗ ${name} 未上传：${ev.msg}`, 'err');
      }
    }));""")

p.write_text(s, encoding='utf-8')
print('patched')
