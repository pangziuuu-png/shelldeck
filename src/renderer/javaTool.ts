/**
 * 工具箱 → Java 诊断 (design/v42-java.html). Parsing lives in main/javadiag.ts (pure, shared);
 * collection runs over SSH in the main process (api.jd*), all read-only.
 */
import { h, clear, call, modal, toast } from './util';
import { S } from './state';
import { head, sd, copy } from './toolKit';
import {
  detectKind, parseThreadDumps, analyzeThreads, parseHsErr, crashSignature, parseHisto, analyzeHisto, parseGc, analyzeGc, parseException,
  foldFrames, toMarkdown, shortLock, fmtBytes, fmtCount, fmtSec, pct, shortMethod,
  type Finding, type ThreadReport, type HsErr, type HistoReport, type GcReport, type ExcReport, type ThreadDump, type JThread, type DiagKind,
} from '../main/javadiag';

/** One loaded file (dropped, opened, pasted or collected). */
interface Src { name: string; kind: DiagKind; text: string; at?: number }

type Tab = 'threads' | 'hserr' | 'histo' | 'gc' | 'exception' | 'raw';
const TAB_LABEL: Record<Tab, string> = { threads: '线程', hserr: '崩溃日志', histo: '内存', gc: 'GC', exception: '异常', raw: '原始文件' };

export function javaTool(): HTMLElement {
  let srcs: Src[] = [];
  let tab: Tab = 'threads';
  /** What the analysed files belong to, shown in the header ("dpaas-gateway.jar (12874) · dpaas-gw-01"). */
  let subject = '';
  const body = h('div', { class: 'jd-body' });
  const exportBtn = h('button', { class: 'btn sm', style: { display: 'none' }, onclick: () => exportReport() }, '导出报告');
  const clearBtn = h('button', { class: 'btn sm ghost', style: { display: 'none' }, onclick: () => { srcs = []; subject = ''; draw(); } }, '清空');
  const hd = head('Java 诊断', '线程 dump · 崩溃日志 · GC 日志 · 异常堆栈 · 类直方图', exportBtn, clearBtn,
    h('button', { class: 'btn', onclick: () => pickLocal() }, '打开文件'),
    h('button', { class: 'btn pri', onclick: () => collectDialog() }, '⇩ 从服务器采集'));
  const sub = hd.querySelector('.d') as HTMLElement;
  const root = h('div', { class: 'tl-tool jd' },
    hd,
    body);

  // ---- loading ----
  const add = (list: Src[], who?: string) => {
    const useful = list.filter((s) => s.text.trim());
    if (!useful.length) return toast('没有内容', 'err');
    const unknown = useful.filter((s) => s.kind === 'unknown');
    if (unknown.length === useful.length) return toast('认不出这个文件：支持线程 dump、hs_err_pid*.log、GC 日志、jmap -histo 和异常堆栈', 'err');
    srcs = [...srcs, ...useful];
    if (who) subject = who;
    const first = useful.find((s) => s.kind !== 'unknown')!;
    tab = first.kind === 'unknown' ? 'raw' : (first.kind as Tab);
    draw();
  };
  const fromText = (name: string, text: string): Src => ({ name, text, kind: detectKind(text) });
  const loadPath = async (p: string) => {
    try {
      const f = await sd().tools.readFile(p, 60);
      add([fromText(f.name, new TextDecoder('utf-8').decode(f.bytes))]);
    } catch (e: any) { toast(e.message, 'err'); }
  };
  const pickLocal = async () => {
    const p = await sd().tools.pickFile('打开 Java 诊断文件', ['txt', 'log', 'tdump', 'out', 'histo']);
    if (p) loadPath(p);
  };
  root.addEventListener('dragover', (e) => { e.preventDefault(); root.classList.add('over'); });
  root.addEventListener('dragleave', (e) => { if (e.target === root) root.classList.remove('over'); });
  root.addEventListener('drop', async (e) => {
    e.preventDefault(); root.classList.remove('over');
    const files = [...(e.dataTransfer?.files ?? [])];
    for (const f of files) await loadPath(sd().pathOf(f));
    if (!files.length) { const t = e.dataTransfer?.getData('text/plain'); if (t) add([fromText('粘贴的内容', t)]); }
  });

  const kindsLoaded = () => new Set(srcs.map((s) => s.kind));
  const tabsShown = (): Tab[] => {
    const have = kindsLoaded();
    const out: Tab[] = (['threads', 'hserr', 'histo', 'gc', 'exception'] as const).filter((k) => have.has(k));
    if (srcs.length) out.push('raw');
    return out;
  };

  // ---- drawing ----
  const draw = () => {
    exportBtn.style.display = srcs.length ? '' : 'none';
    clearBtn.style.display = srcs.length ? '' : 'none';
    sub.textContent = srcs.length ? [subject, `${srcs.length} 个文件`].filter(Boolean).join(' · ') : '线程 dump · 崩溃日志 · GC 日志 · 异常堆栈 · 类直方图';
    if (!srcs.length) return clear(body, empty());
    const tabs = tabsShown();
    if (!tabs.includes(tab)) tab = tabs[0];
    const count = (k: Tab) => {
      if (k === 'threads') { const r = threadReport(); return r ? String(r.total) : ''; }
      if (k === 'raw') return String(srcs.length);
      return String(srcs.filter((s) => s.kind === k).length);
    };
    clear(body,
      h('div', { class: 'jd-tabs' }, tabs.map((k) => h('span', { class: `t ${k === tab ? 'on' : ''}`, onclick: () => { tab = k; draw(); } }, TAB_LABEL[k], h('small', null, count(k))))),
      h('div', { class: 'jd-page' }, tab === 'threads' ? threadsPage() : tab === 'hserr' ? hserrPage() : tab === 'histo' ? histoPage() : tab === 'gc' ? gcPage() : tab === 'exception' ? excPage() : rawPage()));
  };

  const empty = () => {
    const paste = h('textarea', { class: 'tl-in jd-paste', rows: 5, spellcheck: false, placeholder: '也可以直接粘贴：jstack 输出、异常堆栈、GC 日志……' }) as HTMLTextAreaElement;
    return h('div', { class: 'jd-empty' },
      h('div', { class: 'jd-drop' },
        h('div', { class: 'big' }, '把文件拖到这里'),
        h('div', { class: 'd' }, '一次可以拖多个；同一个进程的多份线程 dump 会按时间排好一起比'),
        h('div', { class: 'jd-k' }, ['jstack 输出', 'hs_err_pid*.log', 'gc.log', '异常堆栈', 'jmap -histo'].map((x) => h('span', null, x)))),
      paste,
      h('div', { class: 'jd-ebar' }, h('button', { class: 'btn', onclick: () => add([fromText('粘贴的内容', paste.value)]) }, '分析粘贴的内容'),
        h('span', { class: 'd' }, '全部在本机分析，不上传任何地方。人在服务器上时用「从服务器采集」更省事。')));
  };

  // ---------------------------------------------------------------- threads
  let threadCache: { key: string; dumps: ThreadDump[]; r: ThreadReport } | undefined;
  const threadReport = () => {
    const ts = srcs.filter((s) => s.kind === 'threads');
    if (!ts.length) return undefined;
    const key = ts.map((s) => s.name + s.text.length).join('|');
    if (threadCache?.key !== key) {
      const dumps = ts.flatMap((s) => parseThreadDumps(s.text));
      threadCache = { key, dumps, r: analyzeThreads(dumps) };
    }
    return threadCache.r;
  };
  let tq = '';
  let tstate = '';
  let openGroup: string | undefined;
  const threadsPage = () => {
    const r = threadReport()!;
    const dumps = threadCache!.dumps;
    const stuckSet = new Set(r.stuck);
    const groups = r.groups.filter((g) => (!tstate || g.state === tstate) && (!tq || g.names.some((n) => n.toLowerCase().includes(tq)) || g.top.toLowerCase().includes(tq)));
    const qIn = h('input', { class: 'in jd-q', placeholder: '⌕ 线程名或方法', value: tq, oninput: (e: any) => { tq = e.target.value.trim().toLowerCase(); const at = e.target.selectionStart; draw(); const n = body.querySelector('.jd-q') as HTMLInputElement | null; n?.focus(); n?.setSelectionRange(at, at); } });
    const stat = (cls: string, n: number, l: string, st?: string) => h('div', { class: `jd-st ${cls}${st && tstate === st ? ' on' : ''}`, onclick: st ? () => { tstate = tstate === st ? '' : st; draw(); } : undefined }, h('div', { class: 'n' }, String(n)), h('div', { class: 'l' }, l));
    return [
      h('div', { class: 'jd-meta d' }, [r.jvm, r.at, dumps.length > 1 ? `${dumps.length} 份 dump，显示最后一份` : ''].filter(Boolean).join(' · ')),
      findingsView(r.findings),
      r.deadlocks.map((dl) => h('div', { class: 'jd-chain' }, dl.threads.map((t, i) => [
        h('span', { class: 'nd' }, h('b', null, t.name), h('span', null, t.holds ? `拿着 ${short(t.holds)}` : `等 ${short(t.waitsFor)}`)),
        h('span', { class: 'ar' }, i === dl.threads.length - 1 ? '→ 等 → 回到开头' : '→ 等 →')]))),
      h('div', { class: 'jd-stats', style: { flexWrap: 'nowrap' } },
        stat('r', r.byState.BLOCKED ?? 0, 'BLOCKED', 'BLOCKED'),
        dumps.length > 1 && stat('r', r.stuck.length, `${dumps.length} 次都没动`),
        stat('y', r.byState.WAITING ?? 0, 'WAITING', 'WAITING'),
        stat('g', r.byState.RUNNABLE ?? 0, 'RUNNABLE', 'RUNNABLE'),
        stat('b', r.byState.TIMED_WAITING ?? 0, 'TIMED_WAITING', 'TIMED_WAITING'),
        stat('', r.total, '线程总数')),
      r.hotCpu.length > 0 && h('div', { class: 'jd-hot' }, h('span', { class: 'd' }, 'CPU 用得最多：'), r.hotCpu.slice(0, 3).map((x) => h('span', { class: 'mono' }, `${x.name}（${fmtSec(x.cpuMs / 1000)}，${x.top}）`))),
      h('div', { class: 'jd-bar' }, qIn, tstate && h('span', { class: 'jd-chip', onclick: () => { tstate = ''; draw(); } }, `只看 ${tstate} ✕`), h('span', { class: 'grow' }), h('span', { class: 'd' }, `${groups.length} 组`)),
      h('div', { class: 'jd-tg' },
        h('div', { class: 'hr' }, h('span'), h('span', null, '线程组（相同栈归并）'), h('span', null, '状态'), dumps.length > 1 ? h('span', null, `${dumps.length} 次都在`) : h('span'), h('span', { class: 'num' }, '线程数')),
        groups.slice(0, 200).map((g) => {
          const isOpen = openGroup === g.key;
          const hot = g.state === 'BLOCKED' || (g.stuck ?? 0) > 0 && g.count >= 5;
          return [
            h('div', { class: `rw${hot ? ' hot' : ''}${isOpen ? ' open' : ''}`, onclick: () => { openGroup = isOpen ? undefined : g.key; draw(); } },
              h('span', { class: 'ar' }, isOpen ? '▾' : '▸'),
              h('span', { class: 'nm' }, g.name, h('span', { class: 'st2 mono' }, g.top)),
              h('span', null, h('span', { class: `jd-tag ${stCls(g.state)}` }, g.state + (g.stateDetail ? ` · ${g.stateDetail}` : ''))),
              dumps.length > 1 ? h('span', { class: g.stuck === g.count && g.count ? 'red' : 'd' }, g.stuck ? (g.stuck === g.count ? '是 · 一直没动' : `${g.stuck} 个没动`) : '在变化') : h('span'),
              h('span', { class: 'num' }, String(g.count))),
            isOpen && h('div', { class: 'jd-open' },
              g.count > 1 && h('div', { class: 'd jd-names' }, g.names.slice(0, 40).join('、') + (g.names.length > 40 ? ` 等 ${g.names.length} 个` : '')),
              stackView(g.sample, stuckSet)),
          ];
        }),
        groups.length > 200 && h('div', { class: 'd', style: { padding: '8px 12px' } }, `只显示前 200 组，共 ${groups.length} 组；用搜索缩小范围`)),
    ];
  };
  const stackView = (th: JThread, stuck: Set<string>) => {
    const pre = h('div', { class: 'jd-code' });
    pre.append(h('div', { class: 'dim' }, `"${th.name}"${th.num !== undefined ? ` #${th.num}` : ''}${th.daemon ? ' daemon' : ''}${th.nid ? ` nid=${th.nid}` : ''}${th.cpuMs !== undefined ? ` cpu=${th.cpuMs}ms` : ''}${stuck.has(th.name) ? '  · 每份 dump 都一样' : ''}`));
    pre.append(h('div', null, `   java.lang.Thread.State: `, h('span', { class: th.state === 'BLOCKED' ? 'r2' : '' }, th.state), th.stateDetail ? ` (${th.stateDetail})` : ''));
    const lockAt = new Map<number, string[]>();
    // Lock lines follow the frame they belong to; we only know their order, so show them after the first frame.
    const lockLines = th.locks.map((l) => `- ${l.kind === 'waiting' ? 'waiting to lock' : l.kind === 'parking' ? 'parking to wait for' : l.kind === 'waiting-on' ? 'waiting on' : l.kind} <${l.addr}>${l.cls ? ` (a ${l.cls})` : ''}`);
    if (lockLines.length) lockAt.set(0, lockLines);
    let idx = 0;
    for (const it of foldFrames(th.frames, 2)) {
      if ('fold' in it) {
        const n = it.fold.length;
        const fold = h('div', { class: 'fold', onclick: () => { fold.replaceWith(...it.fold.map((f) => h('div', { class: 'fr' }, `\tat ${f}`))); } }, `\t▸ 展开 ${n} 层框架栈（${[...new Set(it.fold.map((f) => pkgOf(f)))].slice(0, 3).join(', ')}）`);
        pre.append(fold);
        idx += n;
      } else {
        pre.append(h('div', { class: `fr${it.mine ? ' mine' : ''}` }, `\tat ${it.frame}`));
        for (const l of lockAt.get(idx) ?? []) pre.append(h('div', { class: 'hl' }, `\t${l}`));
        idx++;
      }
    }
    if (th.owns.length) pre.append(h('div', { class: 'dim' }, `\n   Locked ownable synchronizers: ${th.owns.join(', ')}`));
    return h('div', { class: 'jd-codewrap' }, h('span', { class: 'tl-cp', onclick: () => copy(threadText(th)) }, '复制'), pre);
  };

  // ---------------------------------------------------------------- hs_err
  const hserrPage = () => {
    const files = srcs.filter((s) => s.kind === 'hserr').map((s) => ({ s, h: parseHsErr(s.text) }));
    const sigs = new Map<string, number>();
    for (const f of files) sigs.set(crashSignature(f.h), (sigs.get(crashSignature(f.h)) ?? 0) + 1);
    return files.map(({ s, h: e }, i) => {
      const same = sigs.get(crashSignature(e)) ?? 1;
      const facts: [string, string | undefined][] = [
        ['崩溃时间', e.time], ['信号', e.signal && `${e.signal}${e.address ? ` · 地址 ${e.address}` : ''}`], ['出错帧', e.problematicFrame],
        ['崩溃线程', e.thread && `"${e.thread}"${e.threadState ? ` · ${e.threadState}` : ''}`], ['JVM', [e.jre, e.gc].filter(Boolean).join(' · ') || undefined],
        ['命令行', e.commandLine], ['JVM 参数', e.jvmArgs], ['运行时长', e.elapsed], ['主机', e.host], ['系统', e.os], ['内存', e.memory], ['堆', e.heap],
      ];
      return h('div', { class: 'jd-file' },
        files.length > 1 && h('div', { class: 'jd-fname mono' }, s.name),
        findingsView([{ level: 'bad', title: e.title, detail: e.detail },
          ...(i === 0 && same > 1 ? [{ level: 'warn' as const, title: `同一处崩了 ${same} 次`, detail: `这次加载的 ${files.length} 个崩溃日志里有 ${same} 个出错帧相同（${e.library ?? '同一个位置'}）。不是偶发，按上面的方向查。` }] : [])]),
        h('div', { class: 'jd-kv' }, facts.filter(([, v]) => v).map(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v mono' }, v!)])),
        (e.javaFrames.length > 0 || e.nativeFrames.length > 0) && h('div', { class: 'jd-codewrap' },
          h('div', { class: 'jd-code' },
            e.problematicFrame && h('div', { class: 'r2' }, `# ${e.problematicFrame}`),
            e.nativeFrames.length > 0 && [h('div', { class: 'dim' }, 'Native frames:'), e.nativeFrames.slice(0, 15).map((f) => h('div', { class: /^C\s/.test(f) ? 'hl' : '' }, f))],
            e.javaFrames.length > 0 && [h('div', { class: 'dim' }, 'Java frames:'), e.javaFrames.slice(0, 25).map((f) => h('div', { class: /^[jJ]\s+(?!java\.|jdk\.|sun\.)/.test(f) ? 'mine' : '' }, f))])),
        h('div', { class: 'jd-ebar' }, h('button', { class: 'btn sm', onclick: () => { tab = 'raw'; rawPick = srcs.indexOf(s); draw(); } }, '看原文')));
    });
  };

  // ---------------------------------------------------------------- histogram
  const histoPage = () => srcs.filter((s) => s.kind === 'histo').map((s) => {
    const r: HistoReport = analyzeHisto(parseHisto(s.text));
    const max = r.top[0]?.bytes || 1;
    return h('div', { class: 'jd-file' },
      srcs.filter((x) => x.kind === 'histo').length > 1 && h('div', { class: 'jd-fname mono' }, s.name),
      findingsView(r.findings),
      h('div', { class: 'jd-meta d' }, `共 ${fmtBytes(r.totalBytes)}，按占用排序（jmap -histo 只统计类，不是完整堆分析；要看引用链用 Eclipse MAT）`),
      h('div', { class: 'jd-bars' }, r.top.map((x, i) => h('div', { class: 'bar' },
        h('span', { class: 'nm mono', title: x.cls }, x.cls),
        h('span', { class: 'tr' }, h('span', { class: 'fl', style: { width: `${Math.max(1, (x.bytes / max) * 100)}%`, background: i === 0 ? 'var(--red)' : i === 1 ? 'var(--yellow)' : 'var(--blue, #4493f8)' } })),
        h('span', { class: 'ct mono' }, fmtBytes(x.bytes)),
        h('span', { class: 'ct2 mono d' }, `${fmtCount(x.instances)} 个 · ${pct(x.bytes / r.totalBytes)}`)))));
  });

  // ---------------------------------------------------------------- GC
  const gcPage = () => srcs.filter((s) => s.kind === 'gc').map((s) => {
    const ev = parseGc(s.text);
    const r: GcReport = analyzeGc(ev);
    return h('div', { class: 'jd-file' },
      srcs.filter((x) => x.kind === 'gc').length > 1 && h('div', { class: 'jd-fname mono' }, s.name),
      findingsView(r.findings),
      ev.length > 1 && gcChart(ev, r),
      h('div', { class: 'jd-kv' },
        ([['GC 次数', `${r.events} 次，其中 full GC ${r.fulls} 次`], ['日志覆盖', fmtSec(r.spanS)], ['总停顿', `${fmtSec(r.totalPauseMs / 1000)}${r.pauseRatio ? `（${pct(r.pauseRatio)} 的时间）` : ''}`],
          ['最长停顿', r.maxPauseMs ? `${fmtSec(r.maxPauseMs / 1000)} · ${r.maxPauseKind}` : '—'], ['堆上限', r.capMb ? fmtBytes(r.capMb * 1048576) : '—']] as [string, string][])
          .map(([k, v]) => [h('span', { class: 'k' }, k), h('span', { class: 'v mono' }, v)])));
  });
  const gcChart = (ev: ReturnType<typeof parseGc>, r: GcReport) => {
    const W = 900, H = 170, L = 48, R = 12, T = 12, B = 22;
    const t0 = ev[0].t, t1 = ev[ev.length - 1].t || t0 + 1;
    const top = Math.max(r.capMb ?? 0, ...ev.map((e) => e.beforeMb)) || 1;
    const x = (t: number) => L + ((t - t0) / Math.max(1e-6, t1 - t0)) * (W - L - R);
    const y = (mb: number) => T + (1 - mb / top) * (H - T - B);
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag: string, a: Record<string, string | number>) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(a)) n.setAttribute(k, String(v)); return n; };
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'jd-gc' });
    for (const f of [0, 0.25, 0.5, 0.75, 1]) {
      svg.append(el('line', { x1: L, x2: W - R, y1: y(top * f), y2: y(top * f), class: 'gl' }));
      const tx = el('text', { x: L - 6, y: y(top * f) + 3, class: 'yl', 'text-anchor': 'end' }); tx.textContent = fmtBytes(top * f * 1048576); svg.append(tx);
    }
    // Thin all-events line (after GC), then dots; full GC after-heap dots in red on top.
    const step = Math.max(1, Math.floor(ev.length / 1500));
    const pts = ev.filter((_, i) => i % step === 0).map((e) => `${x(e.t).toFixed(1)},${y(e.afterMb).toFixed(1)}`).join(' ');
    svg.append(el('polyline', { points: pts, class: 'ln' }));
    for (const e of ev.filter((e) => e.full)) svg.append(el('circle', { cx: x(e.t), cy: y(e.afterMb), r: 3.5, class: 'full' }));
    const lx = el('text', { x: L, y: H - 6, class: 'yl' }); lx.textContent = '开始'; svg.append(lx);
    const rx = el('text', { x: W - R, y: H - 6, class: 'yl', 'text-anchor': 'end' }); rx.textContent = `+${fmtSec(t1 - t0)}`; svg.append(rx);
    return h('div', { class: 'jd-gcwrap' }, h('div', { class: 'jd-legend d' }, '— 每次 GC 后的堆　', h('span', { class: 'red' }, '●'), ' full GC 后的堆（一直往上走 = 回收不掉）'), svg);
  };

  // ---------------------------------------------------------------- exceptions
  const excPage = () => srcs.filter((s) => s.kind === 'exception').map((s) => {
    const r: ExcReport | null = parseException(s.text);
    if (!r) return h('div', { class: 'd' }, `${s.name}：没找到完整的异常堆栈`);
    return h('div', { class: 'jd-file' },
      findingsView([{ level: 'bad', title: r.title, detail: r.detail }]),
      h('div', { class: 'jd-chainlist' }, r.chain.map((c, i) => h('div', { class: `jd-exc${i === r.chain.length - 1 ? ' root' : ''}` },
        h('div', { class: 'hd' }, h('span', { class: 'd' }, i === 0 ? '抛出' : i === r.chain.length - 1 ? '根因' : `第 ${i + 1} 层`), h('b', { class: 'mono' }, c.cls), c.message && h('span', { class: 'msg' }, c.message)),
        h('div', { class: 'jd-code' }, foldFrames(c.frames, 2).map((it) => 'fold' in it
          ? h('div', { class: 'fold', onclick: (e: any) => e.currentTarget.replaceWith(...it.fold.map((f) => h('div', { class: 'fr' }, `\tat ${f}`))) }, `\t▸ 展开 ${it.fold.length} 层框架栈`)
          : h('div', { class: `fr${it.mine ? ' mine' : ''}` }, `\tat ${it.frame}`)), c.more > 0 && h('div', { class: 'dim' }, `\t... ${c.more} more`))))));
  });

  // ---------------------------------------------------------------- raw
  let rawPick = 0;
  const rawPage = () => {
    if (rawPick >= srcs.length) rawPick = 0;
    const s = srcs[rawPick];
    const KIND: Record<DiagKind, string> = { threads: '线程 dump', hserr: '崩溃日志', histo: '类直方图', gc: 'GC 日志', exception: '异常', unknown: '认不出' };
    return [
      h('div', { class: 'jd-files' }, srcs.map((x, i) => h('div', { class: `f2${i === rawPick ? ' on' : ''}`, onclick: () => { rawPick = i; draw(); } },
        h('span', { class: 'nmf mono' }, x.name), h('span', { class: 'tagf' }, KIND[x.kind]), h('span', { class: 'szf mono' }, fmtBytes(new Blob([x.text]).size)),
        h('span', { class: 'x', title: '移除', onclick: (e: Event) => { e.stopPropagation(); srcs.splice(i, 1); draw(); } }, '✕')))),
      h('div', { class: 'jd-ebar' }, h('span', { class: 'grow' }),
        h('button', { class: 'btn sm', onclick: () => copy(s.text) }, '复制全文'),
        h('button', { class: 'btn sm', onclick: async () => { const p = await sd().tools.saveText(s.name.replace(/[\\/:*?"<>|]/g, '_'), s.text, 'utf-8'); if (p) toast(`已保存到 ${p}`, 'ok'); } }, '另存为')),
      h('pre', { class: 'jd-raw' }, s.text.length > 2_000_000 ? s.text.slice(0, 2_000_000) + '\n\n…（只显示前 2 MB，另存为可看完整内容）' : s.text),
    ];
  };

  // ---------------------------------------------------------------- report
  const exportReport = async () => {
    const parts: string[] = [];
    const tr = threadReport();
    if (tr) parts.push(toMarkdown({ title: `线程 dump${subject ? ` · ${subject}` : ''}`, findings: tr.findings,
      facts: [['线程数', String(tr.total)], ['状态', Object.entries(tr.byState).map(([k, v]) => `${k} ${v}`).join('，')], ['dump 份数', String(tr.dumps)], ...(tr.jvm ? [['JVM', tr.jvm] as [string, string]] : [])],
      extra: ['| 线程组 | 状态 | 数量 | 位置 |', '| --- | --- | --- | --- |', ...tr.groups.slice(0, 15).map((g) => `| ${g.name} | ${g.state} | ${g.count} | \`${g.top.replace(/\|/g, '\\|')}\` |`)].join('\n'),
      code: tr.groups[0] ? threadText(tr.groups[0].sample) : undefined }));
    for (const s of srcs.filter((x) => x.kind === 'hserr')) {
      const e: HsErr = parseHsErr(s.text);
      parts.push(toMarkdown({ title: `崩溃日志 · ${s.name}`, findings: [{ level: 'bad', title: e.title, detail: e.detail }],
        facts: ([['时间', e.time], ['信号', e.signal], ['出错帧', e.problematicFrame], ['线程', e.thread], ['JVM', e.jre], ['命令行', e.commandLine]] as [string, string | undefined][]).filter(([, v]) => v) as [string, string][],
        code: [e.problematicFrame && `# ${e.problematicFrame}`, ...e.javaFrames.slice(0, 15)].filter(Boolean).join('\n') }));
    }
    for (const s of srcs.filter((x) => x.kind === 'histo')) {
      const r = analyzeHisto(parseHisto(s.text));
      parts.push(toMarkdown({ title: `类直方图 · ${s.name}`, findings: r.findings, extra: ['| 类 | 实例数 | 占用 |', '| --- | --- | --- |', ...r.top.slice(0, 10).map((x) => `| \`${x.cls}\` | ${fmtCount(x.instances)} | ${fmtBytes(x.bytes)} |`)].join('\n') }));
    }
    for (const s of srcs.filter((x) => x.kind === 'gc')) {
      const r = analyzeGc(parseGc(s.text));
      parts.push(toMarkdown({ title: `GC 日志 · ${s.name}`, findings: r.findings, facts: [['GC 次数', `${r.events}（full ${r.fulls}）`], ['覆盖', fmtSec(r.spanS)], ['最长停顿', fmtSec(r.maxPauseMs / 1000)]] }));
    }
    for (const s of srcs.filter((x) => x.kind === 'exception')) {
      const r = parseException(s.text);
      if (r) parts.push(toMarkdown({ title: '异常', findings: [{ level: 'bad', title: r.title, detail: r.detail }], code: r.chain.map((c) => `${c.cls}: ${c.message}\n${c.frames.slice(0, 8).map((f) => `\tat ${f}`).join('\n')}`).join('\nCaused by: ') }));
    }
    if (!parts.length) return toast('没有可以导出的分析结果', 'err');
    const md = parts.join('\n\n---\n\n');
    const name = `java-诊断-${(subject.split(' ')[0] || 'report').replace(/[\\/:*?"<>|]/g, '_')}-${new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')}.md`;
    const r = await modal<'copy' | 'save'>('导出报告', h('div', null, h('div', { class: 'd', style: { marginBottom: '8px' } }, '一份 Markdown：结论、关键数字和栈片段，可以直接贴到问题单里。'), h('pre', { class: 'jd-raw', style: { maxHeight: '320px' } }, md)),
      [{ label: '取消' }, { label: '复制', value: 'copy' }, { label: '保存为 .md', kind: 'pri', value: 'save' }], 720);
    if (r === 'copy') copy(md);
    if (r === 'save') { const p = await sd().tools.saveText(name, md, 'utf-8'); if (p) toast(`已保存到 ${p}`, 'ok'); }
  };

  // ---------------------------------------------------------------- collect from server
  const collectDialog = async () => {
    const ssh = S.data.connections.filter((c) => c.type === 'ssh');
    if (!ssh.length) return toast('还没有 SSH 连接', 'err');
    const last = localStorage.getItem('sd.jd.lastConn');
    const place = (c: (typeof ssh)[number]) => { const e = S.envOf(c); const p = S.data.projects.find((x) => x.id === e?.projectId); return `${p?.name ?? ''} · ${e?.name ?? ''}`; };
    const sel = h('select', { class: 'in' }, ssh.map((c) => h('option', { value: c.id, selected: c.id === last ? true : undefined }, `${c.name}　${place(c)}`))) as HTMLSelectElement;
    const procBox = h('div', { class: 'jd-jps' }, h('div', { class: 'd', style: { padding: '10px' } }, '选好连接后点「列出进程」'));
    const items: Record<string, boolean> = { threads: true, histo: true, flags: true, hserr: true, gc: false };
    const ITEM: [string, string, string][] = [
      ['threads', '线程 dump × 3，间隔 5 秒', 'jstack -l，看线程是持续卡住还是只是那一瞬'],
      ['histo', '类直方图', 'jmap -histo，哪个类占内存最多（不是完整堆转储，不触发 GC）'],
      ['flags', 'JVM 参数和内存', 'jcmd VM.flags / VM.version / GC.heap_info'],
      ['hserr', 'hs_err_pid*.log', '工作目录和 /tmp 下最近 7 天这个进程的崩溃日志'],
      ['gc', 'GC 日志', '从 -Xlog:gc / -Xloggc 参数里找路径，只取最后 10 MB'],
    ];
    const checks = h('div', { class: 'jd-cl' }, ITEM.map(([k, l, d]) => h('label', null, h('input', { type: 'checkbox', checked: items[k], onchange: (e: any) => (items[k] = e.target.checked) }), h('span', null, l, h('span', { class: 'd2' }, d)))));
    const progBox = h('div', { class: 'jd-pg' });
    let job: string | undefined;
    let me = '';
    let procs: any[] = [];
    let pid: number | undefined;
    let running = false;
    let stopped = false;
    const drawProcs = () => clear(procBox, procs.length
      ? procs.map((p) => h('div', { class: `j${p.pid === pid ? ' on' : ''}`, onclick: () => { if (running) return; pid = p.pid; drawProcs(); } },
          h('span', { class: 'pid mono' }, String(p.pid)), h('span', { class: 'nmj', title: p.cmd }, p.name),
          p.user && p.user !== me && h('span', { class: 'usr d', title: '以这个用户执行 jstack' }, p.user),
          p.hsErr.length > 0 && h('span', { class: 'bad' }, `有 ${p.hsErr.length} 个 hs_err`),
          h('span', { class: 'mem mono' }, `${fmtBytes(p.rssKb * 1024)}${p.xmxMb ? ` / ${fmtBytes(p.xmxMb * 1048576)}` : ''}`)))
      : h('div', { class: 'd', style: { padding: '10px' } }, '这台服务器上没有运行中的 Java 进程（容器里的 Java 要连到容器所在的方式里看）'));
    const listBtn = h('button', { class: 'btn sm', onclick: async () => {
      if (running) return;
      if (job) { call('jdClose', job).catch(() => undefined); job = undefined; }
      clear(procBox, h('div', { class: 'd', style: { padding: '10px' } }, '⏳ 正在连接并列出 Java 进程…'));
      try {
        const r = await call<{ job: string; me: string; procs: any[] }>('jdOpen', sel.value);
        job = r.job; me = r.me; procs = r.procs; pid = procs.find((p) => p.hsErr.length)?.pid ?? procs[0]?.pid;
        localStorage.setItem('sd.jd.lastConn', sel.value);
        drawProcs();
      } catch (e: any) { clear(procBox, h('div', { class: 'res bad', style: { margin: '6px' } }, `✗ ${e.message}`)); }
    } }, '列出进程');
    sel.addEventListener('change', () => { if (job) { call('jdClose', job).catch(() => undefined); job = undefined; } procs = []; pid = undefined; clear(procBox, h('div', { class: 'd', style: { padding: '10px' } }, '点「列出进程」')); });

    const run = async (): Promise<boolean | undefined> => {
      if (running) return undefined;
      if (!job || pid === undefined) { toast('先列出进程并选一个', 'err'); return undefined; }
      const chosen = Object.keys(items).filter((k) => items[k]);
      if (!chosen.length) { toast('至少勾一项', 'err'); return undefined; }
      const p = procs.find((x) => x.pid === pid)!;
      const steps = await call<{ id: string; label: string; kind: string }[]>('jdSteps', job, pid, chosen, 3);
      if (!steps.length) { toast(items.gc && chosen.length === 1 ? '这个进程没有配置 GC 日志文件（-Xlog:gc:file=… / -Xloggc:…）' : '没有可以采集的内容', 'err'); return undefined; }
      running = true; stopped = false;
      const rows = new Map(steps.map((s) => [s.id, h('div', { class: 'ln' }, h('span', { class: 'ic' }, '○'), h('b', null, s.label), h('span', { class: 'mono d' }))]));
      clear(progBox, h('div', { class: 'cf-fl' }, '采集进度'), [...rows.values()]);
      progBox.scrollIntoView({ block: 'end' });
      const got: Src[] = [];
      const at = Date.now();
      for (const [i, s] of steps.entries()) {
        if (stopped) break;
        const row = rows.get(s.id)!;
        const set = (ic: string, cls: string, txt: string) => { (row.querySelector('.ic') as HTMLElement).textContent = ic; row.className = `ln ${cls}`; (row.querySelector('.mono') as HTMLElement).textContent = txt; };
        if (s.kind === 'threads' && i > 0 && steps[i - 1].kind === 'threads') { set('◐', 'run', '等 5 秒…'); await new Promise((r) => setTimeout(r, 5000)); if (stopped) break; }
        set('◐', 'run', '执行中…');
        const r = await call<{ ok: boolean; text: string; error?: string; ms: number; bytes: number }>('jdRun', job, pid, chosen, 3, s.id).catch((e: any) => ({ ok: false, text: '', error: e.message, ms: 0, bytes: 0 }));
        if (r.ok) {
          const extra = s.kind === 'threads' ? `${(r.text.match(/java\.lang\.Thread\.State:/g) ?? []).length} 个线程 · ` : '';
          set('✓', 'ok', `${extra}${fmtBytes(r.bytes)} · ${fmtSec(r.ms / 1000)}`);
          const fname = s.kind === 'threads' ? `jstack-${p.pid}-${s.id.slice(2)}.txt` : s.kind === 'histo' ? `histo-${p.pid}.txt` : s.kind === 'flags' ? `jvm-${p.pid}.txt` : s.kind === 'gc' ? `gc-${p.pid}.log` : s.label;
          got.push({ name: fname, text: r.text, kind: s.kind === 'flags' ? 'unknown' : detectKind(r.text), at: Date.now() });
        } else set('✕', 'bad', r.error ?? '失败');
      }
      running = false;
      if (!got.some((g) => g.kind !== 'unknown')) { toast(stopped ? '已停止' : '没有采集到可分析的内容', 'err'); return undefined; }
      // Collected files replace what was loaded before: they describe one process at one moment.
      srcs = [];
      const conn = S.conn(sel.value);
      add(got, `${p.name} (${p.pid}) · ${conn?.name ?? ''} · ${new Date(at).toLocaleString()}`);
      return true;
    };

    const res = await modal<boolean>('从服务器采集', h('div', { class: 'jd-dlg' },
      h('label', { class: 'cf-fl' }, '连接'), h('div', { class: 'jd-row' }, sel, listBtn),
      h('label', { class: 'cf-fl' }, 'Java 进程'), procBox,
      h('div', { class: 'cf-fh' }, '进程用户和登录用户不一样时，会用 su / sudo -n 以进程用户执行（attach 要求同一个用户）'),
      h('label', { class: 'cf-fl' }, '采集内容'), checks,
      h('div', { class: 'cf-fh' }, '⚠ 全部是只读命令，不会重启或暂停业务进程。jstack 会让 JVM 短暂停顿（通常几十毫秒）。结果只保存在本机。'),
      progBox),
    [{ label: '关闭', act: () => { stopped = true; return false; } }, { label: '开始采集', kind: 'pri', act: run }], 600);
    stopped = true;
    if (job) call('jdClose', job).catch(() => undefined);
    void res;
  };

  draw();
  return root;
}

// ---------------------------------------------------------------- helpers
function findingsView(fs: Finding[]) {
  return fs.map((f) => h('div', { class: `jd-vd ${f.level}` }, h('span', { class: 'ic' }, f.level === 'bad' ? '⛔' : f.level === 'warn' ? '⚠' : '✓'),
    h('div', null, h('b', null, f.title), h('div', { class: 'dt' }, f.detail))));
}
const stCls = (s: string) => (s === 'BLOCKED' ? 'blk' : s === 'RUNNABLE' ? 'run' : 'wai');
const short = shortLock;
const pkgOf = (f: string) => { const m = /^(?:[\w.-]+@[\w.-]+\/)?([a-z]\w*(?:\.[a-z]\w*){0,1})/.exec(f.trim()); return m ? m[1] : '框架'; };
function threadText(th: JThread): string {
  return [`"${th.name}"${th.nid ? ` nid=${th.nid}` : ''}`, `   java.lang.Thread.State: ${th.state}${th.stateDetail ? ` (${th.stateDetail})` : ''}`,
    ...th.locks.map((l) => `\t- ${l.kind} <${l.addr}> (a ${l.cls})`), ...th.frames.map((f) => `\tat ${f}`)].join('\n');
}
void shortMethod;
