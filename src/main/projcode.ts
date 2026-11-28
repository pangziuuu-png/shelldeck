import { pinyin } from 'pinyin-pro';

/**
 * Project codes: the stable identity of a project for team upload/download and pack import.
 * Names can change freely; codes are fixed once confirmed.
 * Format: uppercase letters, digits, - _ . ; 2..40 chars; starts with a letter or digit.
 */
export const CODE_RE = /^[A-Z0-9][A-Z0-9._-]{1,39}$/;

/** Uppercase and trim what the user typed (no other rewriting: what they see is what's checked). */
export function normalizeCode(s: string): string {
  return s.trim().toUpperCase();
}

export function codeProblem(code: string): string | null {
  if (!code) return '请填写项目编号';
  if (code.length < 2) return '编号至少 2 位';
  if (code.length > 40) return '编号最多 40 位';
  if (/\s/.test(code)) return '编号不能有空格';
  if (/[^\x00-\x7f]/.test(code)) return '编号只能用字母、数字和 - _ .，不能有中文';
  if (!/^[A-Z0-9]/.test(code)) return '编号要以字母或数字开头';
  if (!CODE_RE.test(code)) return '编号只能用字母、数字和 - _ .';
  return null;
}

/** Pinyin initials of the Chinese part + letters/digits kept, uppercased: 某市智慧园区 -> MSZHYQ. */
export function initials(name: string): string {
  const raw = pinyin(name, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('');
  return raw.toUpperCase().replace(/[^A-Z0-9]+/g, '').slice(0, 24);
}

/** Suggested code for a new project: initials + -YYMM, unique among `taken` (adds -2, -3 ...). */
export function suggestCode(name: string, taken: Iterable<string>, now = new Date(), withDate = true): string {
  const used = new Set([...taken].map((c) => c.toUpperCase()));
  let base = initials(name) || 'P';
  if (base.length < 2) base = `${base}P`;
  if (withDate) base = `${base}-${String(now.getFullYear()).slice(2)}${String(now.getMonth() + 1).padStart(2, '0')}`;
  base = base.slice(0, 36);
  if (!used.has(base)) return base;
  for (let i = 2; ; i++) if (!used.has(`${base}-${i}`)) return `${base}-${i}`;
}
