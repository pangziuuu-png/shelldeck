"""One-off patch: show rz/sz progress in the SSH tab's transfer queue."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')

anchor = "    this.off.push(window.sd.on('transfer:progress',"
if anchor not in s:
    raise SystemExit('anchor not found')

block = """    // rz / sz: the main process runs the ZMODEM protocol; we only show progress.
    let zmJob: string | undefined;
    this.off.push(window.sd.on('zm:event', (sid: string, ev: any) => {
      if (sid !== this.sid) return;
      if (ev.type === 'ask') {
        this.term.write(`\\r\\n\\x1b[90m[${ev.kind === 'upload' ? 'rz：请在弹出的窗口中选择要上传的文件' : `sz：选择 ${ev.name} 的保存位置`}]\\x1b[0m\\r\\n`);
      } else if (ev.type === 'progress') {
        zmJob ??= this.addJob(`${ev.dir === 'up' ? 'rz ↑' : 'sz ↓'} ${ev.name}`, ev.dir);
        this.progress(zmJob, ev.done, ev.total);
      } else if (ev.type === 'done') {
        if (zmJob) this.finishJob(zmJob, ev.ok, ev.ok ? '完成' : '失败');
        zmJob = undefined;
        toast(ev.msg, ev.ok ? 'ok' : 'err');
        if (ev.ok) this.cd(this.pathInput.value);
      }
    }));
"""
s = s.replace(anchor, block + anchor, 1)
p.write_text(s, encoding='utf-8')
print('patched')
