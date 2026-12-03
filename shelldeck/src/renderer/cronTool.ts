import { h, clear } from './util';
import { copyBtn, seg, head } from './toolKit';
import {
  parseCron, nextRuns, describe, describeField, cronNotes, toDialects, generate, CronError, FIELD_LABEL,
  type Cron, type Dialect, type FieldName, type Freq,
} from '../main/cron';

/** Cron 表达式 (design/v30-cron.html): parse + explain + next runs, warnings, and a generator. */
const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
const fmtRun = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${WEEK[d.getDay()]} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
function fromNow(d: Date): string {
  const s = Math.round((d.getTime() - Date.now()) / 1000);
  if (s < 60) return `${s} 秒后`;
  if (s < 3600) return `${Math.round(s / 60)} 分钟后`;
  if (s < 86400) return `${Math.round(s / 3600)} 小时后`;
  return `${Math.round(s / 86400)} 天后`;
}
const DIALECT_LABEL: Record<Dialect, string> = { linux: 'Linux crontab · 5 段', quartz: 'Quartz / XXL-JOB · 带秒', spring: 'Spring @Scheduled · 带秒' };

const PRESETS: [string, string][] = [
  ['每分钟', '* * * * *'], ['每 5 分钟', '*/5 * * * *'], ['每小时整点', '0 * * * *'], ['每天凌晨 2 点', '0 2 * * *'],
  ['工作日 9 点', '0 9 * * 1-5'], ['每周一', '0 0 * * 1'], ['每月 1 号', '0 0 1 * *'], ['每月最后一天', '0 0 0 L * ?'],
];

export function cronTool(): HTMLElement {
  let mode = 'parse' as 'parse' | 'gen';
  let dialect = 'auto' as Dialect | 'auto';
  const input = h('input', { class: 'in mono tl-cron-in', placeholder: '30 2 * * 1-5  或  0 30 2 ? * MON-FRI  或整行粘贴 crontab -l 的内容', spellcheck: false }) as HTMLInputElement;
  const out = h('div', { class: 'tl-cron-out' });
  let allRuns: Date[] = [];

  const render = () => {
    clear(out);
    const v = input.value.trim();
    if (!v) return;
    let c: Cron;
    try { c = parseCron(v, dialect); } catch (e: any) {
      out.append(h('div', { class: 'tl-warn bad' }, `✕ ${e instanceof CronError ? e.message : String(e.message ?? e)}`));
      return;
    }
    allRuns = nextRuns(c, new Date(), 10);
    const notes = cronNotes(c);
    const broken = notes.some((n) => n.level === 'err');
    out.append(h('div', { class: `tl-cron-sum ${broken ? 'bad' : ''}` },
      h('b', null, describe(c)), h('span', { class: 'tl-tag ok' }, DIALECT_LABEL[c.dialect] + (c.macro ? ` · ${c.macro}` : '')),
      h('span', { class: 'grow' }),
      c.command && [h('span', { class: 'd' }, '命令：'), h('span', { class: 'mono tl-cron-cmd', title: c.command }, c.command)],
      copyBtn(() => (c.command ? v.slice(0, v.length - c.command.length).trim() : v), '复制表达式')));
    for (const n of notes) out.append(h('div', { class: `tl-warn ${n.level === 'err' ? 'bad' : ''}` }, `${n.level === 'err' ? '✕' : '⚠'} ${n.text}`));

    const order: FieldName[] = c.dialect === 'linux' ? ['min', 'hour', 'dom', 'month', 'dow'] : ['sec', 'min', 'hour', 'dom', 'month', 'dow', ...(c.fields.year.any && c.fields.year.raw === '*' && v.split(/\s+/).length < 7 ? [] : ['year' as FieldName])];
    const cols = '70px 110px 1fr';
    const fieldsTbl = h('div', null, h('div', { class: 'tl-lab' }, '每一段的意思'), h('div', { class: 'tl-tbl' },
      h('div', { class: 'tl-tr tl-th', style: { gridTemplateColumns: cols } }, h('span', null, '段'), h('span', null, '写的是'), h('span', null, '意思')),
      order.map((k) => {
        const f = c.fields[k];
        const plain = f.any || f.question;
        return h('div', { class: 'tl-tr', style: { gridTemplateColumns: cols } }, h('span', { class: 'd' }, FIELD_LABEL[k]), h('span', { class: 'mono' }, f.raw), h('span', { class: plain ? 'd' : '' }, describeField(f, c)));
      })));
    const runsTbl = h('div', null,
      h('div', { class: 'tl-lab' }, `接下来 ${allRuns.length || ''} 次执行（本机时间）`, allRuns.length > 0 && copyBtn(() => allRuns.map(fmtRun).join('\n'), '复制全部')),
      h('div', { class: 'tl-tbl' }, allRuns.length
        ? allRuns.map((d) => h('div', { class: 'tl-tr', style: { gridTemplateColumns: '1fr auto' } }, h('span', { class: 'mono' }, fmtRun(d)), h('span', { class: 'd' }, fromNow(d))))
        : h('div', { class: 'tl-tr bad', style: { gridTemplateColumns: '1fr' } }, '未来 8 年内都不会执行（比如 2 月 30 号这种不存在的日期）')));
    out.append(h('div', { class: 'tl-two tl-cron-two' }, fieldsTbl, runsTbl));

    // The other spellings.
    const d = toDialects(c);
    const rows: [string, string | undefined][] = [['Linux crontab', d.linux], ['Quartz / XXL-JOB', d.quartz], ['Spring @Scheduled', d.spring]];
    out.append(h('div', { class: 'tl-info tl-cron-conv' },
      h('div', { class: 'd' }, '其他写法（Quartz 的星期 1 = 周日，Spring 和 Linux 的 1 = 周一，这里已经换算好）'),
      rows.map(([k, val]) => h('div', { class: 'tl-cron-row' }, h('span', { class: 'k' }, k),
        val ? [h('span', { class: 'mono v' }, val), copyBtn(() => val)] : h('span', { class: 'd' }, 'Linux crontab 不支持这种写法（L / W / # / 年 / 秒）')))));
  };
  input.addEventListener('input', render);
  const presets = h('div', { class: 'tl-bar' }, h('span', { class: 'd' }, '常用：'), PRESETS.map(([l, e]) => h('button', { class: 'btn sm', title: e, onclick: () => { input.value = e; render(); } }, l)));
  const parseView = h('div', { class: 'tl-tool-sub' },
    h('div', { class: 'tl-bar' }, h('span', { class: 'd' }, '格式'),
      seg<Dialect | 'auto'>([['auto', '自动识别'], ['linux', 'Linux（5 段）'], ['quartz', 'Quartz / XXL-JOB'], ['spring', 'Spring @Scheduled']], () => dialect, (v) => { dialect = v; render(); })),
    input, presets, out);

  // ---- generator
  let freq = 'daily' as Freq;
  let every = 5, hh = 2, mm = 30;
  let days = 'all' as 'all' | 'workday' | 'weekend';
  const wds = new Set([1]);
  let dom = 1;
  const genOut = h('div');
  const opts = h('div', { class: 'tl-bar' });
  const timeIn = h('input', { class: 'in mono', type: 'time', value: '02:30', style: { width: '110px' }, oninput: (e: Event) => { const [a, b] = (e.target as HTMLInputElement).value.split(':').map(Number); hh = a || 0; mm = b || 0; gen(); } }) as HTMLInputElement;
  const num = (val: number, min: number, max: number, set: (n: number) => void) => h('input', { class: 'in mono', type: 'number', min, max, value: String(val), style: { width: '70px' }, oninput: (e: Event) => { const n = Number((e.target as HTMLInputElement).value); if (n >= min && n <= max) { set(n); gen(); } } });
  const drawOpts = () => clear(opts,
    freq === 'minutes' && [h('span', { class: 'd' }, '每'), num(every, 1, 59, (n) => (every = n)), h('span', { class: 'd' }, '分钟')],
    freq === 'hourly' && [h('span', { class: 'd' }, '第'), num(mm, 0, 59, (n) => (mm = n)), h('span', { class: 'd' }, '分')],
    (freq === 'daily' || freq === 'weekly' || freq === 'monthly') && [h('span', { class: 'd' }, '时间'), timeIn],
    (freq === 'daily' || freq === 'hourly') && [h('span', { class: 'd' }, '哪几天'), seg<'all' | 'workday' | 'weekend'>([['all', '每天'], ['workday', '工作日'], ['weekend', '周末']], () => days, (v) => { days = v; gen(); })],
    freq === 'weekly' && [h('span', { class: 'd' }, '星期'), h('span', { class: 'tl-seg' }, [1, 2, 3, 4, 5, 6, 0].map((w) => h('span', { class: wds.has(w) ? 'on' : '', onclick: (e: Event) => { wds.has(w) ? wds.size > 1 && wds.delete(w) : wds.add(w); (e.target as HTMLElement).classList.toggle('on', wds.has(w)); gen(); } }, WEEK[w])))],
    freq === 'monthly' && [h('span', { class: 'd' }, '每月'), num(dom, 1, 31, (n) => (dom = n)), h('span', { class: 'd' }, '号')]);
  const gen = () => {
    const e = generate({ freq, every, hour: hh, minute: mm, days, weekdays: [...wds], dom });
    const c = parseCron(e, 'linux');
    const d = toDialects(c);
    const runs = nextRuns(c, new Date(), 3);
    const rows: [string, string][] = [['Linux crontab', e], ['Quartz / XXL-JOB', d.quartz], ['Spring @Scheduled', d.spring]];
    clear(genOut,
      h('div', { class: 'tl-cron-sum' }, h('b', null, describe(c))),
      h('div', { class: 'tl-kv' },
        rows.map(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v tl-cron-big' }, v), copyBtn(() => v)]),
        h('span', { class: 'k' }, '下次执行'), h('span', { class: 'v' }, runs.map(fmtRun).join('  ·  ')), h('span')),
      h('div', { class: 'tl-bar' }, h('button', { class: 'btn', onclick: () => { input.value = e; dialect = 'auto'; setMode('parse'); render(); } }, '→ 放到解析里看')));
  };
  const genView = h('div', { class: 'tl-tool-sub' },
    h('div', { class: 'tl-bar' }, h('span', { class: 'd' }, '频率'),
      seg<Freq>([['minutes', '每 N 分钟'], ['hourly', '每小时'], ['daily', '每天'], ['weekly', '每周'], ['monthly', '每月']], () => freq, (v) => { freq = v; drawOpts(); gen(); })),
    opts, genOut);
  drawOpts(); gen();

  const body = h('div', { class: 'tl-tool-sub' });
  const modeSeg = h('span');
  const setMode = (v: typeof mode) => {
    mode = v;
    clear(modeSeg, seg<'parse' | 'gen'>([['parse', '解析'], ['gen', '生成']], () => mode, setMode));
    clear(body, v === 'parse' ? parseView : genView);
    if (v === 'parse') input.focus();
  };
  setMode('parse');
  return h('div', { class: 'tl-tool' },
    head('Cron 表达式', 'Linux crontab · Quartz · Spring @Scheduled · XXL-JOB'),
    h('div', { class: 'tl-bar' }, modeSeg), body);
}
