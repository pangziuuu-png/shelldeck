"""One-off patch: Xshell import endpoints on Api."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
s = p.read_text(encoding='utf-8')


def rep(old: str, new: str) -> None:
    global s
    if old not in s:
        raise SystemExit(f'pattern not found: {old[:80]!r}')
    s = s.replace(old, new, 1)


rep("import { RemoteEdits } from './remoteedit';",
    "import { RemoteEdits } from './remoteedit';\nimport { scanXshell, defaultXshellDirs, XshSession } from './xshell';")

rep("""  // ---- remote edit ----""",
    """  // ---- Xshell import ----
  xshDefaultDirs() {
    return defaultXshellDirs();
  }
  /** Parse only; nothing is saved until xshImport. */
  xshScan(dir: string) {
    return scanXshell(dir);
  }
  /**
   * Import selected sessions. Each top-level Xshell folder becomes a project
   * (sessions in the root go to `defaultProject`); everything lands in that
   * project's test environment so nothing is silently treated as production.
   * Duplicates (same host+port+user in the target env) are skipped.
   */
  xshImport(items: XshSession[], defaultProject: string) {
    const d = this.store.data;
    const envFor = (projectName: string) => {
      let p = d.projects.find((x) => x.name === projectName);
      if (!p) {
        this.saveProject({ name: projectName });
        p = d.projects.find((x) => x.name === projectName)!;
      }
      return d.envs.find((e) => e.projectId === p!.id && e.kind === 'test') ?? d.envs.find((e) => e.projectId === p!.id)!;
    };
    let added = 0;
    let dup = 0;
    for (const it of items) {
      if (it.skip || !it.host) continue;
      const project = it.group ? it.group.split('/')[0] : defaultProject;
      const env = envFor(project);
      const exists = d.connections.some((c) => c.envId === env.id && c.type === 'ssh' && c.host === it.host && c.port === it.port && (c.username ?? '') === (it.username ?? ''));
      if (exists) { dup++; continue; }
      const sub = it.group.split('/').slice(1).join('/');
      this.saveConnection({
        id: '', envId: env.id, name: sub ? `${sub}/${it.name}` : it.name, type: 'ssh',
        host: it.host, port: it.port, username: it.username || 'root',
        authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true,
        owner: 'personal', createdAt: 0,
      } as Connection);
      added++;
    }
    return { added, dup };
  }

  // ---- remote edit ----""")

p.write_text(s, encoding='utf-8')
print('patched')
