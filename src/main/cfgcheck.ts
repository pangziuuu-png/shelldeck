import YAML from 'yaml';

export interface CheckResult { ok: boolean; message: string; line?: number }

/** Validates config text by format before it is published. */
export function checkFormat(type: string, text: string): CheckResult {
  const t = type.toLowerCase();
  try {
    if (t === 'yaml' || t === 'yml') {
      const docs = YAML.parseAllDocuments(text);
      for (const d of docs) {
        if (d.errors.length) {
          const e = d.errors[0];
          return { ok: false, message: `YAML 格式错误：${e.message.split('\n')[0]}`, line: e.linePos?.[0]?.line };
        }
      }
      return { ok: true, message: 'YAML 格式校验通过' };
    }
    if (t === 'json') {
      if (!text.trim()) return { ok: true, message: '内容为空' };
      try {
        JSON.parse(text);
      } catch (e: any) {
        const pos = /position (\d+)/.exec(e.message);
        const line = pos ? text.slice(0, Number(pos[1])).split('\n').length : undefined;
        return { ok: false, message: `JSON 格式错误：${e.message}`, line };
      }
      return { ok: true, message: 'JSON 格式校验通过' };
    }
    if (t === 'properties') {
      const lines = text.split(/\r?\n/);
      const seen = new Map<string, number>();
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i].trim();
        if (!l || l.startsWith('#') || l.startsWith('!')) continue;
        const m = /^((?:\\.|[^=:\s])+)\s*[=:\s]/.exec(l) ?? /^((?:\\.|[^=:\s])+)$/.exec(l);
        if (!m) return { ok: false, message: `第 ${i + 1} 行不是 key=value 格式`, line: i + 1 };
        const k = m[1];
        if (seen.has(k)) return { ok: false, message: `重复的 key：${k}（第 ${seen.get(k)} 行和第 ${i + 1} 行）`, line: i + 1 };
        seen.set(k, i + 1);
      }
      return { ok: true, message: 'Properties 格式校验通过' };
    }
  } catch (e: any) {
    return { ok: false, message: e.message };
  }
  return { ok: true, message: '文本格式不做校验' };
}

export type DiffOp = { t: 'same' | 'del' | 'add'; a?: number; b?: number; text: string };

/** Line diff (LCS). Inputs over ~4000 lines each fall back to a whole replace. */
export function lineDiff(a: string, b: string): DiffOp[] {
  const A = a.split(/\r?\n/), B = b.split(/\r?\n/);
  const n = A.length, m = B.length;
  if (n * m > 16_000_000) return [...A.map((text, i) => ({ t: 'del' as const, a: i + 1, text })), ...B.map((text, i) => ({ t: 'add' as const, b: i + 1, text }))];
  const L: Uint32Array[] = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out: DiffOp[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (A[i] === B[j]) { out.push({ t: 'same', a: i + 1, b: j + 1, text: A[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) { out.push({ t: 'del', a: i + 1, text: A[i] }); i++; }
    else { out.push({ t: 'add', b: j + 1, text: B[j] }); j++; }
  }
  while (i < n) { out.push({ t: 'del', a: i + 1, text: A[i] }); i++; }
  while (j < m) { out.push({ t: 'add', b: j + 1, text: B[j] }); j++; }
  return out;
}

/** Number of changed hunks and changed lines. */
export function diffStats(ops: DiffOp[]) {
  let hunks = 0, lines = 0, inHunk = false;
  for (const o of ops) {
    if (o.t === 'same') { inHunk = false; continue; }
    lines++;
    if (!inHunk) { hunks++; inHunk = true; }
  }
  return { hunks, lines };
}
