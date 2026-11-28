"""One-off patch: switch the SSH tab's SFTP panel to folder-aware transfers."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:70]!r}')
    s = s.replace(old, new, 1)


rep(
    "interface FileEntry { name: string; dir: boolean; link: boolean; size: number; mtime: number; mode: string }",
    "interface FileEntry { name: string; dir: boolean; link: boolean; size: number; mtime: number; mode: string }\n"
    "interface TreeProgress { files: number; totalFiles: number; bytes: number; totalBytes: number; current: string }",
)

rep(
    "this.off.push(window.sd.on('transfer:progress', (job: string, done: number, total: number) => this.progress(job, done, total)));",
    "this.off.push(window.sd.on('transfer:progress', (job: string, done: number, total: number, tree?: TreeProgress) => this.progress(job, done, total, tree)));",
)

rep(
    """  private progress(job: string, done: number, total: number) {
    const j = this.jobs.get(job);
    if (!j) return;
    const pct = total ? Math.floor((done / total) * 100) : 0;
    j.bar.style.width = `${pct}%`;
    j.txt.textContent = `${pct}% · ${fmtBytes(total)}`;
  }""",
    """  private progress(job: string, done: number, total: number, tree?: TreeProgress) {
    const j = this.jobs.get(job);
    if (!j) return;
    const pct = total ? Math.floor((done / total) * 100) : tree && tree.totalFiles ? Math.floor((tree.files / tree.totalFiles) * 100) : 0;
    j.bar.style.width = `${pct}%`;
    // Folders show "files done / total"; single files show percent and size.
    j.txt.textContent = tree && tree.totalFiles > 1 ? `${tree.files} / ${tree.totalFiles} 个 · ${fmtBytes(total)}` : `${pct}% · ${fmtBytes(total)}`;
    if (tree?.current) j.row.title = tree.current;
  }""",
)

rep(
    "await call('sftpUpload', this.sid, local, dir, id);",
    "await call('sftpUploadTree', this.sid, local, dir, id);",
)

rep(
    """  private async pickUpload() {
    for (const p of await window.sd.dlg.openFiles()) this.upload(p);
  }""",
    """  private async pickUpload() {
    for (const p of await window.sd.dlg.openFiles()) this.upload(p);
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
    const id = this.addJob(`📁 ${name}/ → ${this.downloadDir}`, 'down');
    try {
      const out = await call<string>('sftpDownloadTree', this.sid, remote, this.downloadDir, id);
      this.finishJob(id, true, '完成');
      toast(`已下载文件夹 ${name} 到 ${out}`, 'ok');
    } catch (e: any) {
      this.finishJob(id, false, '失败');
      toast(`下载失败：${e.message}`, 'err');
    }
  }""",
)

rep(
    "!f.dir && h('button', { class: 'icon-btn', title: '下载', onclick: () => this.download(p, f.size) }, '⬇'),",
    "h('button', { class: 'icon-btn', title: f.dir ? '下载整个文件夹' : '下载', onclick: () => (f.dir ? this.downloadFolder(p) : this.download(p, f.size)) }, '⬇'),",
)

rep(
    "h('button', { class: 'icon-btn', title: '上传', onclick: () => this.pickUpload() }, '⬆'),",
    "h('button', { class: 'icon-btn', title: '上传文件', onclick: () => this.pickUpload() }, '⬆'),\n"
    "          h('button', { class: 'icon-btn', title: '上传文件夹', onclick: () => this.pickUploadFolder() }, '📁'),",
)

p.write_text(s, encoding='utf-8')
print('patched')
