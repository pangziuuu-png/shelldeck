/**
 * Cron expressions (design/v30-cron.html). Pure, no I/O; shared with the renderer.
 *
 * Dialects:
 *  - linux:  5 fields  min hour dom month dow; dow 0-7 (0 and 7 = Sunday); dom and dow both
 *            restricted => runs when EITHER matches (Vixie cron).
 *  - quartz: 6-7 fields sec min hour dom month dow [year]; dow 1-7 with 1 = SUNDAY; exactly one of
 *            dom / dow must be '?'; supports L, W, LW, #, L in dow (5L). Used by Quartz, XXL-JOB.
 *  - spring: 6 fields sec min hour dom month dow; dow 0-7 with 0/7 = Sunday, 1 = MONDAY; '?' allowed;
 *            dom and dow both restricted => BOTH must match (Spring CronExpression), supports L, W, #.
 */
export type Dialect = 'linux' | 'quartz' | 'spring';
export type FieldName = 'sec' | 'min' | 'hour' | 'dom' | 'month' | 'dow' | 'year';

export interface Field {
  name: FieldName;
  raw: string;
  /** Allowed values; empty for '?' (no constraint). */
  set: Set<number>;
  any: boolean;        // '*' or '?'
  question: boolean;   // '?'
  /** dom specials */
  last?: number | null;     // L or L-3: offset from last day
  lastWeekday?: boolean;    // LW
  nearestWeekday?: number;  // 15W
  /** dow specials (values in 0..6, Sunday = 0) */
  nth?: [number, number][]; // [dow, n] for 6#3
  lastDow?: number[];       // 5L = last Friday
}

export interface Cron {
  dialect: Dialect;
  fields: Record<FieldName, Field>;
  /** Command after the schedule (crontab line), if any. */
  command?: string;
  macro?: string;
}

export class CronError extends Error { constructor(msg: string, readonly field?: FieldName) { super(msg); } }

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];
const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const FIELD_LABEL: Record<FieldName, string> = { sec: '秒', min: '分', hour: '时', dom: '日', month: '月', dow: '星期', year: '年' };
export { FIELD_LABEL };

const MACROS: Record<string, string> = {
  '@yearly': '0 0 1 1 *', '@annually': '0 0 1 1 *', '@monthly': '0 0 1 * *', '@weekly': '0 0 * * 0',
  '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@hourly': '0 * * * *',
};

/** Field ranges per dialect. dow is converted to Sunday = 0 internally. */
function range(name: FieldName, d: Dialect): [number, number] {
  switch (name) {
    case 'sec': case 'min': return [0, 59];
    case 'hour': return [0, 23];
    case 'dom': return [1, 31];
    case 'month': return [1, 12];
    case 'dow': return d === 'quartz' ? [1, 7] : [0, 7];
    case 'year': return [1970, 2099];
  }
}

/** Raw dow value in the dialect -> 0..6 with Sunday = 0. */
function normDow(v: number, d: Dialect) { return d === 'quartz' ? (v + 6) % 7 : v % 7; }

function names(s: string, name: FieldName, d: Dialect): string {
  // Replace JAN / MON style names with numbers in the dialect's own numbering.
  if (name === 'month') return s.replace(/[A-Z]{3}/gi, (m) => { const i = MONTHS.indexOf(m.toUpperCase()); if (i < 0) throw new CronError(`月份「${m}」不认识`, name); return String(i + 1); });
  if (name === 'dow') return s.replace(/[A-Z]{3}/gi, (m) => { const i = DAYS.indexOf(m.toUpperCase()); if (i < 0) throw new CronError(`星期「${m}」不认识`, name); return String(d === 'quartz' ? i + 1 : i); });
  return s;
}

function parseField(raw: string, name: FieldName, d: Dialect): Field {
  const f: Field = { name, raw, set: new Set(), any: false, question: false };
  const [lo, hi] = range(name, d);
  const bad = (why: string) => new CronError(`${FIELD_LABEL[name]}「${raw}」${why}`, name);
  if (raw === '?') {
    if (name !== 'dom' && name !== 'dow') throw bad('：? 只能用在「日」或「星期」');
    if (d === 'linux') throw bad('：Linux crontab 不支持 ?，用 *');
    f.any = f.question = true;
    return f;
  }
  const num = (s: string) => {
    if (!/^\d+$/.test(s)) throw bad(`：「${s}」不是数字`);
    const n = Number(s);
    if (n < lo || n > hi) throw bad(`：${n} 超出范围 ${lo}-${hi}`);
    return n;
  };
  for (const part0 of raw.split(',')) {
    if (!part0) throw bad('：逗号前后不能为空');
    const part = names(part0, name, d);
    // dom specials
    if (name === 'dom' && d !== 'linux') {
      if (/^L(-\d+)?$/i.test(part)) { f.last = part.length > 1 ? Number(part.slice(2)) : 0; continue; }
      if (/^LW$/i.test(part)) { f.lastWeekday = true; continue; }
      const w = /^(\d+)W$/i.exec(part);
      if (w) { f.nearestWeekday = num(w[1]); continue; }
    }
    // dow specials
    if (name === 'dow' && d !== 'linux') {
      const nth = /^(\d)#([1-5])$/.exec(part);
      if (nth) { (f.nth ??= []).push([normDow(num(nth[1]), d), Number(nth[2])]); continue; }
      const ld = /^(\d)L$/i.exec(part);
      if (ld) { (f.lastDow ??= []).push(normDow(num(ld[1]), d)); continue; }
      if (/^L$/i.test(part)) { (f.lastDow ??= []).push(6); continue; } // Quartz: L alone = Saturday
    }
    const m = /^(\*|\d+(?:-\d+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) throw bad('：写法不对');
    let a: number, b: number;
    if (m[1] === '*') {
      [a, b] = [lo, hi];
      if (!m[2]) f.any = true;
    } else if (m[1].includes('-')) {
      [a, b] = m[1].split('-').map(num);
      if (a > b) throw bad(`：范围 ${a}-${b} 写反了`);
    } else {
      a = num(m[1]);
      b = m[2] ? hi : a; // "5/15" = from 5 to the end, every 15
    }
    const step = m[2] ? Number(m[2]) : 1;
    if (!step) throw bad('：步长不能是 0');
    for (let v = a; v <= b; v += step) f.set.add(name === 'dow' ? normDow(v, d) : v);
  }
  if (name === 'dow' && f.any) f.set = new Set([0, 1, 2, 3, 4, 5, 6]);
  return f;
}

/** Looks like a schedule field (not a command such as /opt/x.sh or echo). */
function fieldTok(t: string): boolean {
  const s = t.replace(/\b(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC|SUN|MON|TUE|WED|THU|FRI|SAT)\b/gi, '0');
  return /^[0-9*?#,\-/LW]+$/i.test(s) && !s.startsWith('/');
}

/** Guess the dialect from the number of fields (5 -> linux, 6/7 -> quartz unless told otherwise). */
export function parseCron(input: string, dialect: Dialect | 'auto' = 'auto'): Cron {
  let s = input.trim().replace(/\s+/g, ' ');
  if (!s) throw new CronError('请输入 cron 表达式');
  let macro: string | undefined;
  let command: string | undefined;
  if (s.startsWith('@')) {
    const [m, ...rest] = s.split(' ');
    if (m === '@reboot') throw new CronError('@reboot 表示开机时执行一次，没有固定的执行时间');
    if (!MACROS[m.toLowerCase()]) throw new CronError(`不认识「${m}」，支持 @yearly @monthly @weekly @daily @hourly @reboot`);
    macro = m.toLowerCase();
    command = rest.join(' ') || undefined;
    s = MACROS[macro];
    dialect = 'linux';
  }
  let parts = s.split(' ');
  // 6-7 schedule-looking tokens = Quartz/Spring; otherwise a crontab line = 5 fields + a command.
  const auto = dialect === 'auto';
  if (parts.length > 5 && (dialect === 'linux' || (auto && !(parts.length <= 7 && parts.every(fieldTok))))) {
    command = parts.slice(5).join(' ');
    parts = parts.slice(0, 5);
  }
  const d: Dialect = !auto ? dialect as Dialect : parts.length === 5 ? 'linux' : 'quartz';
  const want = d === 'linux' ? [5] : d === 'spring' ? [6] : [6, 7];
  if (auto && parts.length < 5) throw new CronError(`只有 ${parts.length} 段：Linux crontab 是 5 段（分 时 日 月 星期），Quartz / Spring 是 6～7 段（前面多一个秒）`);
  if (!want.includes(parts.length)) {
    throw new CronError(d === 'linux' ? `Linux crontab 是 5 段（分 时 日 月 星期），这里有 ${parts.length} 段`
      : d === 'spring' ? `Spring @Scheduled 是 6 段（秒 分 时 日 月 星期），这里有 ${parts.length} 段`
        : `Quartz 是 6 或 7 段（秒 分 时 日 月 星期 [年]），这里有 ${parts.length} 段`);
  }
  const order: FieldName[] = d === 'linux' ? ['min', 'hour', 'dom', 'month', 'dow'] : ['sec', 'min', 'hour', 'dom', 'month', 'dow', 'year'];
  const fields = {} as Record<FieldName, Field>;
  order.forEach((n, i) => { if (parts[i] !== undefined) fields[n] = parseField(parts[i], n, d); });
  if (!fields.sec) fields.sec = { name: 'sec', raw: '0', set: new Set([0]), any: false, question: false };
  if (!fields.year) fields.year = { name: 'year', raw: '*', set: new Set(), any: true, question: false };
  return { dialect: d, fields, command, macro };
}

/** Problems that make the expression not do what people expect (or not start at all). */
export interface Note { level: 'warn' | 'err'; text: string }
export function cronNotes(c: Cron): Note[] {
  const out: Note[] = [];
  const { dom, dow } = c.fields;
  const domSet = !dom.any || dom.last !== undefined || dom.lastWeekday || dom.nearestWeekday !== undefined;
  const dowSet = !dow.any || !!dow.nth || !!dow.lastDow;
  if (c.dialect === 'quartz') {
    if (!dom.question && !dow.question) out.push({ level: 'err', text: 'Quartz 要求「日」和「星期」其中一个写 ?，现在两个都不是 ?，Quartz / XXL-JOB 会直接报错启动不了。' + (dowSet ? '只按星期跑就把「日」改成 ?。' : '把「星期」改成 ? 即可。') + '注意 Quartz 的星期 1 是周日，Spring 的 1 是周一。' });
    else if (dom.question && dow.question) out.push({ level: 'err', text: '「日」和「星期」不能都写 ?，其中一个要写具体值或 *。' });
  }
  if (c.dialect === 'linux' && domSet && dowSet) out.push({ level: 'warn', text: '「日」和「星期」同时写了：Linux cron 是满足任意一个就执行（比如 1 号会跑，每个周一也会跑），不是两个都满足才跑。如果只想按日期跑，把星期改成 *。' });
  if (c.dialect === 'spring' && domSet && dowSet) out.push({ level: 'warn', text: '「日」和「星期」同时写了：Spring 要两个都满足才执行（和 Linux 相反）。' });
  if (c.dialect !== 'quartz' && c.fields.dow.raw.split(',').some((p) => /^7$/.test(p))) out.push({ level: 'warn', text: '星期写 7 表示周日（和 0 一样）。' });
  if (c.fields.sec.raw === '*' && c.dialect !== 'linux') out.push({ level: 'warn', text: '「秒」写了 *：每秒都会执行一次，通常应该写 0。' });
  return out;
}

// ---------------------------------------------------------------- next run times
const daysIn = (y: number, m: number) => new Date(y, m, 0).getDate(); // m is 1-based
function domMatches(f: Field, y: number, m: number, d: number): boolean {
  const last = daysIn(y, m);
  if (f.last !== undefined && f.last !== null && d === last - f.last) return true;
  if (f.lastWeekday) {
    let t = last;
    while ([0, 6].includes(new Date(y, m - 1, t).getDay())) t--;
    if (d === t) return true;
  }
  if (f.nearestWeekday !== undefined) {
    const want = Math.min(f.nearestWeekday, last);
    const wd = new Date(y, m - 1, want).getDay();
    let t = want;
    if (wd === 6) t = want === 1 ? want + 2 : want - 1;
    else if (wd === 0) t = want === last ? want - 2 : want + 1;
    if (d === t) return true;
  }
  return f.set.has(d);
}
function dowMatches(f: Field, y: number, m: number, d: number): boolean {
  const wd = new Date(y, m - 1, d).getDay();
  if (f.nth?.some(([w, n]) => w === wd && Math.ceil(d / 7) === n)) return true;
  if (f.lastDow?.some((w) => w === wd && d + 7 > daysIn(y, m))) return true;
  return f.set.has(wd);
}
/** A dom/dow field that actually limits the days ('*' and '?' don't). */
function restricted(f: Field): boolean {
  if (f.question) return false;
  if (f.name === 'dom') return !f.any || f.last !== undefined || !!f.lastWeekday || f.nearestWeekday !== undefined;
  return !f.any || !!f.nth || !!f.lastDow;
}
function dayMatches(c: Cron, y: number, m: number, d: number): boolean {
  const { dom, dow } = c.fields;
  const domR = restricted(dom), dowR = restricted(dow);
  const A = !domR || domMatches(dom, y, m, d);
  const B = !dowR || dowMatches(dow, y, m, d);
  // Vixie cron: both restricted => either one is enough. Quartz never has both; Spring wants both.
  if (c.dialect === 'linux' && domR && dowR) return domMatches(dom, y, m, d) || dowMatches(dow, y, m, d);
  return A && B;
}

/**
 * Next `n` run times strictly after `from` (local time). Walks day by day, then hour / minute /
 * second inside matching days, so even "every second" stays cheap. Gives up after ~8 years of days.
 */
export function nextRuns(c: Cron, from: Date, n = 10): Date[] {
  const out: Date[] = [];
  const sorted = (f: Field) => [...f.set].sort((a, b) => a - b);
  const secs = sorted(c.fields.sec), mins = sorted(c.fields.min), hours = sorted(c.fields.hour);
  const start = new Date(from.getTime() + 1000 - (from.getTime() % 1000));
  const day = new Date(start.getFullYear(), start.getMonth(), start.getDate());
  for (let i = 0; i < 366 * 8 && out.length < n; i++, day.setDate(day.getDate() + 1)) {
    const y = day.getFullYear(), m = day.getMonth() + 1, d = day.getDate();
    if (!c.fields.year.any && !c.fields.year.set.has(y)) continue;
    if (!c.fields.month.set.has(m) || !dayMatches(c, y, m, d)) continue;
    for (const hh of hours) for (const mm of mins) for (const ss of secs) {
      const t = new Date(y, m - 1, d, hh, mm, ss);
      // DST-free here (China), but guard anyway: the constructed time must be the one asked for.
      if (t.getHours() !== hh || t < start) continue;
      out.push(t);
      if (out.length >= n) return out;
    }
  }
  return out;
}

// ---------------------------------------------------------------- Chinese description
const CN_DOW = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const pad = (n: number) => String(n).padStart(2, '0');
/** Consecutive runs -> "1-5" style ranges. */
function runs(vals: number[]): [number, number][] {
  const r: [number, number][] = [];
  for (const v of vals) { const l = r[r.length - 1]; if (l && v === l[1] + 1) l[1] = v; else r.push([v, v]); }
  return r;
}
function stepOf(raw: string): number | null { const m = /^(?:\*|0)\/(\d+)$/.exec(raw); return m ? Number(m[1]) : null; }

export function describeField(f: Field, c: Cron): string {
  const v = [...f.set].sort((a, b) => a - b);
  const st = stepOf(f.raw);
  switch (f.name) {
    case 'sec': return f.any ? '每秒' : st ? `每 ${st} 秒` : v.length === 1 ? `第 ${v[0]} 秒` : `第 ${list(v)} 秒`;
    case 'min': return f.any ? '每分钟' : st ? `每 ${st} 分钟` : v.length === 1 ? `第 ${v[0]} 分` : `第 ${list(v)} 分`;
    case 'hour': return f.any ? '每小时' : st ? `每 ${st} 小时` : v.length === 1 ? hourWord(v[0]) : `${list(v)} 点`;
    case 'dom': {
      if (f.question) return '不限（看星期）';
      const extra: string[] = [];
      if (f.last !== undefined && f.last !== null) extra.push(f.last ? `倒数第 ${f.last + 1} 天` : '最后一天');
      if (f.lastWeekday) extra.push('最后一个工作日');
      if (f.nearestWeekday !== undefined) extra.push(`离 ${f.nearestWeekday} 号最近的工作日`);
      if (f.any && !extra.length) return '每天';
      return [...(f.any || !v.length ? [] : [`${list(v)} 号`]), ...extra].join('、');
    }
    case 'month': return f.any ? '每月' : st ? `每 ${st} 个月` : `${list(v)} 月`;
    case 'dow': {
      if (f.question) return '不限（看日期）';
      const extra = [...(f.nth ?? []).map(([w, n]) => `第 ${n} 个${CN_DOW[w]}`), ...(f.lastDow ?? []).map((w) => `最后一个${CN_DOW[w]}`)];
      if (f.any && !extra.length) return c.dialect === 'linux' ? '每天' : '不限';
      return [...(f.any || !v.length ? [] : [dowList(v)]), ...extra].join('、');
    }
    case 'year': return f.any ? '每年' : `${list(v)} 年`;
  }
}
function list(v: number[]) { return runs(v).map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join('、'); }
function dowList(v: number[]) {
  // Sunday last reads more naturally: 周一到周五, 周六、周日.
  const k = [...v].map((x) => (x === 0 ? 7 : x)).sort((a, b) => a - b);
  if (k.join() === '1,2,3,4,5') return '周一到周五';
  if (k.join() === '6,7') return '周六、周日';
  return runs(k).map(([a, b]) => (a === b ? CN_DOW[a % 7] : b === a + 1 ? `${CN_DOW[a % 7]}、${CN_DOW[b % 7]}` : `${CN_DOW[a % 7]}到${CN_DOW[b % 7]}`)).join('、');
}
function hourWord(h: number) { return h < 6 ? `凌晨 ${h} 点` : h < 12 ? `上午 ${h} 点` : h === 12 ? '中午 12 点' : h < 18 ? `下午 ${h} 点` : `晚上 ${h} 点`; }

/** One-line summary, e.g. "周一到周五，每天 02:30". */
export function describe(c: Cron): string {
  const { sec, min, hour, dom, month, dow, year } = c.fields;
  const single = (f: Field) => !f.any && f.set.size === 1 && !stepOf(f.raw);
  const one = (f: Field) => [...f.set][0];
  const withSec = c.dialect !== 'linux';
  const secZero = single(sec) && one(sec) === 0;
  // ---- time of day
  let time: string;
  let clock = false; // time is an "HH:MM" clock reading
  if (single(hour) && single(min) && (!withSec || single(sec))) {
    time = `${pad(one(hour))}:${pad(one(min))}${withSec && !secZero ? ':' + pad(one(sec)) : ''}`;
    clock = true;
  } else {
    const secPart = withSec && !secZero ? describeField(sec, c) : '';
    if (hour.any && min.any) time = withSec && !secZero ? (sec.any ? '每秒' : secPart) : '每分钟';
    else if (hour.any) time = single(min) && !secPart ? (one(min) === 0 ? '每小时整点' : `每小时的第 ${one(min)} 分`) : [stepOf(min.raw) ? '' : '每小时', describeField(min, c), secPart].filter(Boolean).join(' ');
    else {
      const hours = stepOf(hour.raw) ? describeField(hour, c) : `${list([...hour.set].sort((a, b) => a - b))} 点`;
      const mins = min.any ? '每分钟' : single(min) ? (one(min) === 0 ? '整点' : `${one(min)} 分`) : describeField(min, c);
      time = [hours, mins, secPart].filter(Boolean).join(' ');
    }
  }
  // ---- which days
  const domR = restricted(dom), dowR = restricted(dow);
  const domTxt = describeField(dom, c), dowTxt = describeField(dow, c);
  const dowPhrase = /^(第|最后)/.test(dowTxt) ? `每月${dowTxt}` : dowTxt;
  let day = '';
  if (domR && dowR) day = c.dialect === 'linux' ? `每月 ${domTxt}，或者每${dowTxt}` : `每月 ${domTxt}，并且是${dowTxt}`;
  else if (dowR) day = dowPhrase;
  else if (domR) day = month.any ? `每月 ${domTxt}` : domTxt;
  const parts = [year.any ? '' : describeField(year, c)].filter(Boolean);
  // "1 月 1 号" reads as one date; month + weekday stays separate ("1 月，周一").
  const mon = month.any ? '' : describeField(month, c);
  if (mon && domR && !dowR) parts.push(`${mon} ${day}`);
  else {
    if (mon) parts.push(mon);
    if (day) parts.push(day);
    else if (clock || mon) parts.push('每天');
  }
  // "每天 02:30" reads as one phrase; everything else is comma separated.
  const head = parts.join('，');
  if (!head) return time;
  return head.endsWith('每天') && clock ? `${head} ${time}` : `${head}，${time}`;
}

// ---------------------------------------------------------------- generate / convert
/** Convert to the three common spellings. Only plain values (no L / W / #) convert to Linux. */
export function toDialects(c: Cron): { linux?: string; quartz: string; spring: string } {
  const f = c.fields;
  const dowNames = (d: Dialect) => {
    if (f.dow.question) return '?';
    if (f.dow.any && !f.dow.nth && !f.dow.lastDow) return '*';
    const parts: string[] = [];
    const v = [...f.dow.set].sort((a, b) => a - b);
    const name = (x: number) => DAYS[x];
    for (const [a, b] of runs(v)) parts.push(a === b ? name(a) : `${name(a)}-${name(b)}`);
    for (const [w, n] of f.dow.nth ?? []) parts.push(`${d === 'quartz' ? w + 1 : w}#${n}`);
    for (const w of f.dow.lastDow ?? []) parts.push(`${d === 'quartz' ? w + 1 : w}L`);
    return parts.join(',');
  };
  const domOf = () => f.dom.raw;
  const domR = !f.dom.any || f.dom.last !== undefined || !!f.dom.lastWeekday || f.dom.nearestWeekday !== undefined;
  const dowR = !f.dow.any || !!f.dow.nth || !!f.dow.lastDow;
  const sec = c.dialect === 'linux' ? '0' : f.sec.raw;
  // Quartz needs exactly one '?'.
  const qDom = dowR ? '?' : domOf() === '?' ? '*' : domOf();
  const qDow = dowR ? dowNames('quartz') : '?';
  const year = f.year.any ? '' : ` ${f.year.raw}`;
  const quartz = `${sec} ${f.min.raw} ${f.hour.raw} ${domR && dowR ? domOf() : qDom} ${f.month.raw} ${domR && dowR ? dowNames('quartz') : qDow}${year}`;
  const spring = `${sec} ${f.min.raw} ${f.hour.raw} ${f.dom.question ? '*' : domOf()} ${f.month.raw} ${f.dow.question ? '*' : dowNames('spring')}`;
  const special = domR && /[LW]/i.test(f.dom.raw) || !!f.dow.nth || !!f.dow.lastDow || !f.year.any || (c.dialect !== 'linux' && f.sec.raw !== '0');
  const linux = special ? undefined : `${f.min.raw} ${f.hour.raw} ${f.dom.question ? '*' : f.dom.raw} ${f.month.raw} ${f.dow.question ? '*' : (() => { const v = [...f.dow.set].sort((a, b) => a - b); return f.dow.any ? '*' : runs(v).map(([a, b]) => (a === b ? String(a) : `${a}-${b}`)).join(','); })()}`;
  return { linux, quartz, spring };
}

export type Freq = 'minutes' | 'hourly' | 'daily' | 'weekly' | 'monthly';
export interface GenOpts { freq: Freq; every?: number; minute?: number; hour?: number; days?: 'all' | 'workday' | 'weekend'; weekdays?: number[]; dom?: number }
/** Build a Linux 5-field expression from simple choices. */
export function generate(o: GenOpts): string {
  const m = o.minute ?? 0, hh = o.hour ?? 0;
  const dowOf = () => (o.days === 'workday' ? '1-5' : o.days === 'weekend' ? '0,6' : '*');
  switch (o.freq) {
    case 'minutes': return `*/${Math.max(1, o.every ?? 5)} * * * *`;
    case 'hourly': return `${m} * * * ${dowOf()}`;
    case 'daily': return `${m} ${hh} * * ${dowOf()}`;
    case 'weekly': return `${m} ${hh} * * ${(o.weekdays?.length ? [...o.weekdays].sort() : [1]).join(',')}`;
    case 'monthly': return `${m} ${hh} ${o.dom ?? 1} * *`;
  }
}
