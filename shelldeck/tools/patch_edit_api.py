"""One-off patch: expose remote-edit methods on Api and clean up on close."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:80]!r}')
    s = s.replace(old, new, 1)


rep("""  // ---- session logs ----""",
    """  // ---- remote edit ----
  async editOpen(sid: string, remote: string) {
    const e = await this.edits.open(sid, remote);
    return { id: e.id, local: e.local };
  }
  editList(sid?: string) {
    return this.edits.list().filter((e) => !sid || e.sid === sid).map((e) => ({ id: e.id, remote: e.remote, uploads: e.uploads, error: e.lastError }));
  }
  editClose(id: string) {
    this.edits.close(id);
  }
  /** Force an upload now (e.g. after an earlier failure). */
  editSync(id: string) {
    return this.edits.sync(id);
  }

  // ---- session logs ----""")

rep("""    s?.close();
    this.logStop(sid);
  }""",
    """    s?.close();
    this.logStop(sid);
    this.edits.closeSession(sid);
  }""")

rep("""    for (const l of this.logs.values()) l.close();
    this.logs.clear();""",
    """    for (const l of this.logs.values()) l.close();
    this.logs.clear();
    this.edits.closeAll();""")

p.write_text(s, encoding='utf-8')
print('patched')
