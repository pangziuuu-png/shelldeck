/**
 * File panel helpers (user request 2026-12-10, "参考 MobaXterm"): sorting, filtering, hidden files,
 * permission bits, path history. Pure, shared with the renderer.
 */
export interface Entry { name: string; dir: boolean; link: boolean; size: number; mtime: number; mode: string; perm?: number; owner?: string; group?: string }
export type SortKey = 'name' | 'size' | 'mtime' | 'perm' | 'owner';
export interface ViewOpts { sort: SortKey; desc: boolean; hidden: boolean; filter: string }

/** Folders always first (like MobaXterm), then by the chosen column; names compare naturally (a2 < a10). */
export function viewEntries(list: Entry[], o: ViewOpts): Entry[] {
  const f = o.filter.trim().toLowerCase();
  const nat = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });
  const by = (a: Entry, b: Entry): number => {
    switch (o.sort) {
      case 'size': return a.size - b.size;
      case 'mtime': return a.mtime - b.mtime;
      case 'perm': return a.mode.localeCompare(b.mode);
      case 'owner': return (a.owner ?? '').localeCompare(b.owner ?? '');
      default: return nat.compare(a.name, b.name);
    }
  };
  return list
    .filter((e) => o.hidden || !e.name.startsWith('.'))
    .filter((e) => !f || e.name.toLowerCase().includes(f))
    .sort((a, b) => {
      if (a.dir !== b.dir) return a.dir ? -1 : 1;
      const r = by(a, b) * (o.desc ? -1 : 1);
      return r || nat.compare(a.name, b.name);
    });
}

/** 0o755 → "755"; three or four octal digits. */
export function octal(perm: number): string {
  const s = (perm & 0o7777).toString(8);
  return perm > 0o777 ? s.padStart(4, '0') : s.padStart(3, '0');
}
/** "755" / "0644" → number, or null when not valid octal. */
export function parseOctal(s: string): number | null {
  const t = s.trim();
  if (!/^[0-7]{3,4}$/.test(t)) return null;
  return parseInt(t, 8);
}
/** rwx flags for owner / group / others, from permission bits. */
export function bitsOf(perm: number): boolean[][] {
  return [6, 3, 0].map((shift) => [4, 2, 1].map((b) => ((perm >> shift) & b) !== 0));
}
export function permOf(bits: boolean[][], special = 0): number {
  let p = special & 0o7000;
  [6, 3, 0].forEach((shift, i) => [4, 2, 1].forEach((b, j) => { if (bits[i][j]) p |= b << shift; }));
  return p;
}

/** Most recent first, no duplicates, normalised (no trailing slash except root), capped. */
export function pushHistory(list: string[], dir: string, max = 15): string[] {
  const d = dir === '/' ? '/' : dir.replace(/\/+$/, '');
  if (!d) return list;
  return [d, ...list.filter((x) => x !== d)].slice(0, max);
}

/** Quote a path for a POSIX shell, for "输入到终端" / cd / tail. */
export function shq(p: string): string {
  return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replace(/'/g, `'\\''`)}'`;
}

/** A file or folder name the user typed: no slashes, not . or .., no control characters. */
export function validName(n: string): string | null {
  const t = n.trim();
  if (!t) return '名称不能为空';
  if (t === '.' || t === '..') return '名称不能是 . 或 ..';
  if (/[\/\0]/.test(t)) return '名称不能包含 /';
  if (/[\x00-\x1f]/.test(t)) return '名称不能包含控制字符';
  return null;
}
