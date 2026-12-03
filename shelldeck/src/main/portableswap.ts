import fs from 'node:fs';
import path from 'node:path';

/**
 * Portable self-update: swap the running exe for the downloaded one, keeping the ORIGINAL file name
 * so desktop shortcuts and pinned taskbar icons keep opening the new version.
 *
 *   ShellDeck-0.25.0-portable.exe   (running)   -> ShellDeck-0.25.0-portable.old.exe
 *   ShellDeck-0.26.0-portable.exe   (download)  -> ShellDeck-0.25.0-portable.exe
 *
 * Windows lets you rename (not overwrite) a running exe, which is what makes this work without a
 * helper process. The .old copy is kept so the user can go back by double-clicking it; the next
 * successful start of a newer version removes it (cleanupOld).
 *
 * Every step is undone if a later one fails, so a failed swap never leaves the user without a
 * working exe under the name their shortcut points at.
 */

export interface SwapPlan {
  /** The exe that's running now (its name is kept). */
  current: string;
  /** Downloaded, verified new exe. */
  downloaded: string;
  /** Where the running exe is moved to. */
  backup: string;
  /** What gets launched: the new version, under the original name. */
  launch: string;
}

/** `ShellDeck-0.25.0-portable.exe` -> `ShellDeck-0.25.0-portable.old.exe`; numbered if taken. */
export function backupName(current: string, exists: (p: string) => boolean = fs.existsSync): string {
  const dir = path.dirname(current);
  const base = path.basename(current).replace(/\.exe$/i, '');
  for (let i = 1; i < 100; i++) {
    const p = path.join(dir, `${base}.old${i === 1 ? '' : i}.exe`);
    if (!exists(p)) return p;
  }
  throw new Error('旧版本备份文件太多，请手动清理 exe 旁边的 .old.exe 文件');
}

export function planSwap(current: string, downloaded: string, exists: (p: string) => boolean = fs.existsSync): SwapPlan {
  if (!/\.exe$/i.test(current)) throw new Error('当前程序不是 exe，不能自动替换');
  if (path.resolve(path.dirname(current)).toLowerCase() !== path.resolve(path.dirname(downloaded)).toLowerCase()) {
    throw new Error('新版本没有下载到当前 exe 所在的文件夹');
  }
  // Same file name (re-download of the same version, or a renamed exe): nothing to swap, just launch.
  if (path.resolve(current).toLowerCase() === path.resolve(downloaded).toLowerCase()) {
    return { current, downloaded, backup: '', launch: current };
  }
  return { current, downloaded, backup: backupName(current, exists), launch: current };
}

export interface SwapFs { rename: (a: string, b: string) => void; exists: (p: string) => boolean }
const realFs: SwapFs = { rename: fs.renameSync, exists: fs.existsSync };

/**
 * Do the two renames. On failure, put things back exactly as they were and throw a message the
 * user can act on (most often: no write access to the folder).
 */
export function applySwap(p: SwapPlan, f: SwapFs = realFs): void {
  if (!p.backup) return;
  if (!f.exists(p.downloaded)) throw new Error('下载的新版本文件不见了，请重新下载');
  try {
    f.rename(p.current, p.backup);
  } catch (e: any) {
    throw new Error(`没法替换当前程序（${why(e)}）。请手动关掉这个，打开新下载的 ${path.basename(p.downloaded)}`);
  }
  try {
    f.rename(p.downloaded, p.current);
  } catch (e: any) {
    // Undo step 1 so the shortcut still finds a working exe.
    try { f.rename(p.backup, p.current); } catch { /* both failed: the backup still has the old version */ }
    throw new Error(`没法把新版本放到原来的位置（${why(e)}）。旧版本没动，请手动打开新下载的 ${path.basename(p.downloaded)}`);
  }
}

const why = (e: any) => (e?.code === 'EPERM' || e?.code === 'EACCES' ? '文件夹没有写入权限' : e?.code === 'EBUSY' ? '文件被占用' : e?.message ?? String(e));

/**
 * The previous swap's backup is kept as a way back until the NEXT upgrade, then removed. Only the
 * exact path recorded at that swap is ever deleted (never a pattern match), and never the running
 * exe. A file that can't be removed (still running, read-only) is reported and left for next time.
 */
export function cleanupBackup(recorded: string | undefined, runningExe: string, f: { exists: (p: string) => boolean; rm: (p: string) => void } = { exists: fs.existsSync, rm: (p) => fs.rmSync(p) }): 'none' | 'removed' | 'kept' {
  if (!recorded) return 'none';
  if (path.resolve(recorded).toLowerCase() === path.resolve(runningExe).toLowerCase()) return 'none';
  if (!/\.old\d*\.exe$/i.test(recorded)) return 'none';
  if (!f.exists(recorded)) return 'none';
  try { f.rm(recorded); return 'removed'; } catch { return 'kept'; }
}
