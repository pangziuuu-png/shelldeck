/**
 * Where ShellDeck keeps its data (user report 2026-12-04: "升级重启后本地数据没了").
 *
 * Before: the installed build used %APPDATA%\ShellDeck\data, the portable build a ShellDeckData
 * folder next to its exe. Same machine, two places. After installing (or after the update put the
 * installer on the desktop shortcut), the user opened the other build and saw an empty ShellDeck.
 *
 * Now there is one default place, %APPDATA%\ShellDeck\data, for both builds. A portable exe only
 * keeps its data next to itself when the user asked for that ("USB stick" mode: portable.flag next
 * to the exe). Data found in the old portable place is copied over once, and the original is kept.
 *
 * Pure decisions here (no Electron); main.ts supplies the paths and does the copy.
 */
import fs from 'node:fs';
import path from 'node:path';

/** A folder holds ShellDeck data when it has the vault (passwords) or the data file. */
export function hasData(dir: string, exists: (p: string) => boolean = fs.existsSync): boolean {
  return exists(path.join(dir, 'vault.bin')) || exists(path.join(dir, 'data.json'));
}

export interface DirInputs {
  /** %APPDATA%\ShellDeck\data */
  standard: string;
  /** Folder of the running exe (PORTABLE_EXECUTABLE_DIR for the portable build). */
  exeDir: string;
  portableBuild: boolean;
  /** SHELLDECK_TEST_DATA_DIR, for tests only. */
  testDir?: string;
  /** Extra folders to look in for old data (e.g. other ShellDeck exes the user ran). */
  candidates?: string[];
  exists?: (p: string) => boolean;
  mtime?: (p: string) => number;
}

export type DirPlan =
  | { dir: string; kind: 'test' | 'usb' | 'standard' }
  /** Standard place is empty and old data was found: copy it there first. */
  | { dir: string; kind: 'migrate'; from: string };

export function planDataDir(o: DirInputs): DirPlan {
  const exists = o.exists ?? fs.existsSync;
  if (o.testDir) return { dir: o.testDir, kind: 'test' };
  const next = path.join(o.exeDir, 'ShellDeckData');
  // USB-stick mode, chosen on purpose: data travels with the exe.
  if (exists(path.join(o.exeDir, 'portable.flag'))) return { dir: next, kind: 'usb' };
  if (hasData(o.standard, exists)) return { dir: o.standard, kind: 'standard' };
  // Standard place is empty: adopt the newest old portable data we can find, if any.
  const mtime = o.mtime ?? ((p: string) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } });
  const found = [next, ...(o.candidates ?? [])]
    .filter((d, i, a) => a.indexOf(d) === i && path.resolve(d) !== path.resolve(o.standard) && hasData(d, exists))
    .sort((a, b) => mtime(path.join(b, 'data.json')) - mtime(path.join(a, 'data.json')));
  if (found[0]) return { dir: o.standard, kind: 'migrate', from: found[0] };
  return { dir: o.standard, kind: 'standard' };
}

/**
 * Copy old data into the (empty) standard folder. Copies to a temp folder first and renames, so a
 * crash halfway never leaves a half-copied store that looks real. The source is left untouched,
 * with a note saying where the data went.
 */
export function migrate(from: string, to: string): void {
  if (hasData(to)) throw new Error('目标位置已经有数据，不覆盖');
  const parent = path.dirname(to);
  fs.mkdirSync(parent, { recursive: true });
  const tmp = `${to}.migrating-${process.pid}`;
  fs.rmSync(tmp, { recursive: true, force: true });
  fs.cpSync(from, tmp, { recursive: true, errorOnExist: false, force: true });
  if (!hasData(tmp)) { fs.rmSync(tmp, { recursive: true, force: true }); throw new Error('复制后没找到数据文件'); }
  // The standard folder may exist with only update.json / packages in it: keep those, then swap.
  if (fs.existsSync(to)) {
    for (const f of fs.readdirSync(to)) {
      const dst = path.join(tmp, f);
      if (!fs.existsSync(dst)) fs.cpSync(path.join(to, f), dst, { recursive: true });
    }
    fs.renameSync(to, `${to}.before-migrate-${Date.now()}`);
  }
  fs.renameSync(tmp, to);
  try {
    fs.writeFileSync(path.join(from, '已迁移-MOVED.txt'),
      `这里的数据已在 ${new Date().toLocaleString()} 复制到：\r\n${to}\r\n\r\n` +
      'ShellDeck 现在统一使用上面的位置（安装版和便携版一样）。这个文件夹保留作为备份，确认新位置一切正常后可以删除。\r\n' +
      '要让便携版把数据放在 exe 旁边（U 盘模式），在 exe 旁边放一个空文件 portable.flag。\r\n', 'utf8');
  } catch { /* read-only stick: fine */ }
}
