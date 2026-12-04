/**
 * Java 诊断 (design/v42-java.html). Pure parsers, no I/O; shared with the renderer.
 *
 *  - Thread dumps (jstack / jcmd Thread.print / kill -3 output), JDK 8 – 25
 *  - hs_err_pid*.log (JVM fatal error log)
 *  - jmap -histo
 *  - GC logs: unified (-Xlog:gc, JDK 9+) and legacy (-XX:+PrintGCDetails, JDK 8)
 *  - Exception stack traces (Caused by chains)
 *
 * Each parser is tolerant: real files are cut off, mixed with other output, or edited by hand.
 */

export type DiagKind = 'threads' | 'hserr' | 'histo' | 'gc' | 'exception' | 'unknown';

/** Guess what a pasted/dropped text is. */
export function detectKind(text: string): DiagKind {
  const head = text.slice(0, 20000);
  if (/A fatal error has been detected by the Java Runtime Environment/.test(head)) return 'hserr';
  if (/^\s*"[^"\n]+"[^\n]*\b(?:prio|tid|nid)=/m.test(head) && /java\.lang\.Thread\.State:/.test(head)) return 'threads';
  if (/^\s*num\s+#instances\s+#bytes\s+class name/m.test(head)) return 'histo';
  if (/\]\[info\]\[gc[\],]|\bPause (?:Young|Full|Remark|Cleanup)\b|\[(?:Full )?GC \(/.test(head)) return 'gc';
  if (/^\s*(?:Exception in thread "[^"]*" )?[\w$.]+(?:Exception|Error|Throwable)\b[^\n]*\n\s+at [\w$.<>]+\(/m.test(head) || /^\s*Caused by: [\w$.]+/m.test(head)) return 'exception';
  return 'unknown';
}

// ---------------------------------------------------------------- frames

/** Package prefixes that are "framework" for collapsing; everything else is the user's code. */
const FRAMEWORK = /^(?:java\.|javax\.|jdk\.|sun\.|com\.sun\.|org\.springframework\.|org\.apache\.(?:catalina|coyote|tomcat|ibatis|ibatis|http|kafka|zookeeper|commons|logging|log4j)\.|org\.apache\.ibatis\.|io\.netty\.|io\.undertow\.|org\.eclipse\.jetty\.|com\.zaxxer\.hikari\.|com\.alibaba\.druid\.|org\.hibernate\.|org\.mybatis\.|com\.baomidou\.|io\.lettuce\.|redis\.clients\.|reactor\.|io\.grpc\.|com\.google\.|com\.fasterxml\.|ch\.qos\.logback\.|org\.slf4j\.|kotlin\.|kotlinx\.|scala\.|feign\.|com\.netflix\.|io\.micrometer\.|org\.aspectj\.|net\.bytebuddy\.|org\.mariadb\.|com\.mysql\.|org\.postgresql\.|oracle\.jdbc\.|io\.opentelemetry\.|org\.quartz\.|com\.xxl\.|tech\.powerjob\.|com\.alibaba\.nacos\.|com\.alibaba\.csp\.|okhttp3\.|okio\.|\$Proxy|jdk\/|Unknown)/;

export function isFramework(frame: string): boolean {
  const m = /^(?:at\s+)?([\w$./]+)/.exec(frame.trim());
  if (!m) return true;
  const f = m[1];
  // Lambdas / generated classes of user code are still user code: Foo$$Lambda/0x… → Foo
  return FRAMEWORK.test(f) || /^\$Proxy|CGLIB\$\$|\$\$EnhancerBy|\$\$FastClassBy|^jdk\.proxy/.test(f);
}

/** "at com.a.B.c(B.java:12)" → "com.a.B.c". Module/loader prefixes ("java.base@21/") are dropped. */
export function frameMethod(frame: string): string {
  const s = frame.trim().replace(/^at\s+/, '');
  const m = /^(?:[\w.-]+(?:@[\w.-]+)?\/)?([^(\s]+)/.exec(s);
  return m ? m[1] : s;
}
/** Short form for display: last class + method, "HikariPool.getConnection". */
export function shortMethod(frame: string): string {
  const full = frameMethod(frame);
  const parts = full.split('.');
  return parts.length >= 2 ? `${parts[parts.length - 2].replace(/\$\$Lambda.*$/, '$$Lambda')}.${parts[parts.length - 1]}` : full;
}

// ---------------------------------------------------------------- thread dumps

export type TState = 'RUNNABLE' | 'BLOCKED' | 'WAITING' | 'TIMED_WAITING' | 'NEW' | 'TERMINATED' | 'UNKNOWN';

export interface LockLine { kind: 'waiting' | 'locked' | 'parking' | 'waiting-on' | 'eliminated'; addr: string; cls: string }

export interface JThread {
  name: string;
  /** Java thread number ("#187"), when printed. */
  num?: number;
  daemon: boolean;
  /** Native thread id as printed (hex 0x… on Linux, decimal on newer JDKs). */
  nid?: string;
  state: TState;
  /** "(parking)", "(on object monitor)", "(sleeping)" */
  stateDetail?: string;
  /** cpu=…ms when the JDK prints it (11+). */
  cpuMs?: number;
  elapsedS?: number;
  frames: string[];
  locks: LockLine[];
  /** Locked ownable synchronizers (j.u.c locks held). */
  owns: string[];
  /** True for VM-internal threads without a Java stack ("GC Thread#0", "VM Thread"). */
  vm: boolean;
}

export interface Deadlock { threads: { name: string; waitsFor: string; heldBy: string; holds?: string }[] }

export interface ThreadDump {
  /** Time line before "Full thread dump", if present. */
  at?: string;
  jvm?: string;
  threads: JThread[];
  /** Deadlocks the JVM itself reported ("Found one Java-level deadlock"). */
  jvmDeadlocks: Deadlock[];
}

const STATES: TState[] = ['RUNNABLE', 'BLOCKED', 'WAITING', 'TIMED_WAITING', 'NEW', 'TERMINATED'];

/**
 * Parse one or more concatenated thread dumps. Several dumps in one text (kill -3 into catalina.out,
 * or three jstack runs in one file) come back as separate entries, in order.
 */
export function parseThreadDumps(text: string): ThreadDump[] {
  const t = text.replace(/\r\n?/g, '\n');
  // Split on "Full thread dump" headers; keep the timestamp line before each.
  const idx: number[] = [];
  const re = /^Full thread dump .*$/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    // Include a preceding "2026-12-04 10:12:33" line.
    const before = t.lastIndexOf('\n', m.index - 2);
    const prevLine = t.slice(before + 1, m.index - 1);
    idx.push(/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(prevLine) ? before + 1 : m.index);
  }
  if (!idx.length) return /java\.lang\.Thread\.State:/.test(t) ? [parseOneDump(t)] : [];
  return idx.map((s, i) => parseOneDump(t.slice(s, idx[i + 1] ?? t.length)));
}

function parseOneDump(t: string): ThreadDump {
  const lines = t.split('\n');
  const d: ThreadDump = { threads: [], jvmDeadlocks: [] };
  const atM = /^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2})/.exec(lines[0] ?? '');
  if (atM) d.at = atM[1];
  const jvmM = /^Full thread dump (.*?):?\s*$/m.exec(t);
  if (jvmM) d.jvm = jvmM[1];

  // The deadlock section repeats thread headers ("worker-a":) — cut it off before parsing threads.
  const dlAt = t.search(/^Found (?:one|\d+) Java-level deadlock/m);
  const body = dlAt >= 0 ? t.slice(0, dlAt) : t;
  if (dlAt >= 0) d.jvmDeadlocks = parseJvmDeadlocks(t.slice(dlAt));

  let cur: JThread | null = null;
  let inOwns = false;
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\s+$/, '');
    const hd = /^"(.+)"\s*(.*)$/.exec(line);
    if (hd && /\b(?:prio|tid|nid|os_prio)=|\bdaemon\b|#\d+/.test(hd[2])) {
      if (cur) d.threads.push(cur);
      inOwns = false;
      const rest = hd[2];
      cur = {
        name: hd[1], daemon: /\bdaemon\b/.test(rest), state: 'UNKNOWN', frames: [], locks: [], owns: [], vm: true,
        num: num(/#(\d+)/.exec(rest)?.[1]), nid: /nid=(\S+)/.exec(rest)?.[1],
        cpuMs: fnum(/cpu=([\d.]+)ms/.exec(rest)?.[1]), elapsedS: fnum(/elapsed=([\d.]+)s/.exec(rest)?.[1]),
      };
      // VM threads print only a header with "runnable"; mark RUNNABLE so they count sensibly.
      if (/\brunnable\s*$/.test(rest)) cur.state = 'RUNNABLE';
      continue;
    }
    if (!cur) continue;
    const st = /^\s*java\.lang\.Thread\.State:\s*(\w+)(?:\s*\((.+)\))?/.exec(line);
    if (st) {
      cur.state = (STATES as string[]).includes(st[1]) ? (st[1] as TState) : 'UNKNOWN';
      cur.stateDetail = st[2];
      cur.vm = false;
      continue;
    }
    if (/^\s*Locked ownable synchronizers:/.test(line)) { inOwns = true; continue; }
    if (inOwns) {
      const o = /^\s*-\s*<(0x[0-9a-f]+)>\s*\(a ([^)]+)\)/.exec(line);
      if (o) cur.owns.push(`${o[2]}@${o[1]}`);
      continue;
    }
    const fr = /^\s+at\s+(.+)$/.exec(line);
    if (fr) { cur.frames.push(fr[1]); cur.vm = false; continue; }
    const lk = /^\s+-\s+(waiting to lock|locked|parking to wait for|waiting on|eliminated)\s+<(0x[0-9a-f]+|no object reference available)>\s*(?:\(a ([^)]+)\))?/.exec(line);
    if (lk) {
      const kind = lk[1] === 'waiting to lock' ? 'waiting' : lk[1] === 'locked' ? 'locked' : lk[1] === 'parking to wait for' ? 'parking' : lk[1] === 'waiting on' ? 'waiting-on' : 'eliminated';
      cur.locks.push({ kind, addr: lk[2], cls: lk[3] ?? '' });
    }
  }
  if (cur) d.threads.push(cur);
  return d;
}

function parseJvmDeadlocks(t: string): Deadlock[] {
  const out: Deadlock[] = [];
  // Each "Found one Java-level deadlock:" block lists '"name":\n  waiting to lock …\n  which is held by "other"'.
  const blocks = t.split(/^Found (?:one|\d+) Java-level deadlock:?\s*$/m).slice(1);
  for (const b of blocks) {
    const part = b.split(/^Java stack information for the threads listed above/m)[0];
    const dl: Deadlock = { threads: [] };
    const re = /^"(.+)":\s*\n\s*waiting (?:to lock|for ownable synchronizer)\s+(?:monitor\s+)?(?:0x[0-9a-f]+,?\s*)?(?:\(object\s+(0x[0-9a-f]+),\s*a\s+([^)]+)\))?[^\n]*\n\s*which is held by "(.+)"/gm;
    let m: RegExpExecArray | null;
    while ((m = re.exec(part))) dl.threads.push({ name: m[1], waitsFor: m[3] ? `${m[3]}@${m[2]}` : '锁', heldBy: m[4] });
    if (!dl.threads.length) continue;
    // Fill "holds" from the next entry: thread X waits for what Y holds.
    for (const x of dl.threads) x.holds = dl.threads.find((y) => y.heldBy === x.name)?.waitsFor;
    out.push(dl);
  }
  return out;
}

const num = (s?: string) => (s === undefined ? undefined : Number(s));
const fnum = (s?: string) => (s === undefined ? undefined : Number(s));

/** Deadlocks found by walking monitors ourselves (works on dumps without the JVM's section, e.g. cut off). */
export function findDeadlocks(d: ThreadDump): Deadlock[] {
  if (d.jvmDeadlocks.length) return d.jvmDeadlocks;
  const holder = new Map<string, JThread>();
  for (const th of d.threads) {
    for (const l of th.locks) if (l.kind === 'locked') holder.set(l.addr, th);
    for (const o of th.owns) holder.set(o.split('@')[1], th);
  }
  const waitsOn = (th: JThread) => th.locks.find((l) => l.kind === 'waiting' || l.kind === 'parking');
  const seen = new Set<string>();
  const out: Deadlock[] = [];
  for (const start of d.threads) {
    if (seen.has(start.name)) continue;
    const path: JThread[] = [];
    let cur: JThread | undefined = start;
    while (cur && !path.includes(cur)) {
      path.push(cur);
      const w = waitsOn(cur);
      const h = w ? holder.get(w.addr) : undefined;
      if (!h || h === cur) { cur = undefined; break; }
      cur = h;
    }
    if (!cur) continue;
    const cycle = path.slice(path.indexOf(cur));
    if (cycle.length < 2 || cycle.some((x) => seen.has(x.name))) continue;
    cycle.forEach((x) => seen.add(x.name));
    out.push({ threads: cycle.map((x, i) => {
      const w = waitsOn(x)!;
      const next = cycle[(i + 1) % cycle.length];
      const held = x.locks.find((l) => l.kind === 'locked' && cycle.some((y) => y !== x && waitsOn(y)?.addr === l.addr));
      return { name: x.name, waitsFor: `${w.cls}@${w.addr}`, heldBy: next.name, holds: held ? `${held.cls}@${held.addr}` : undefined };
    }) });
  }
  return out;
}

/** "http-nio-8080-exec-12" → "http-nio-8080-exec-*", "pool-3-thread-7" → "pool-3-thread-*". */
export function namePattern(name: string): string {
  return name.replace(/\d+(?=\D*$)/, '*').replace(/#\d+$/, '#*');
}

/** Top user-meaningful frames used as the grouping key: first 3 frames is enough to separate call sites. */
function stackKey(th: JThread): string {
  return th.frames.slice(0, 4).map(frameMethod).join('|');
}

export interface ThreadGroup {
  key: string;
  /** Representative name pattern ("http-nio-8080-exec-*"), or several joined when mixed. */
  name: string;
  state: TState;
  stateDetail?: string;
  count: number;
  names: string[];
  /** "HikariPool.getConnection → ConcurrentBag.borrow → park" */
  top: string;
  /** The waited-on lock class (park target / monitor), when common to the group. */
  waitsOn?: string;
  sample: JThread;
  /** Across several dumps: how many members stayed with the same stack in every dump. */
  stuck?: number;
}

/** Group threads that sit on the same stack. VM-internal threads (no Java stack) are left out. */
export function groupThreads(d: ThreadDump): ThreadGroup[] {
  const map = new Map<string, ThreadGroup>();
  for (const th of d.threads) {
    if (th.vm) continue;
    const key = `${th.state}|${stackKey(th)}`;
    let g = map.get(key);
    if (!g) {
      const w = th.locks.find((l) => l.kind === 'waiting' || l.kind === 'parking' || l.kind === 'waiting-on');
      g = { key, name: namePattern(th.name), state: th.state, stateDetail: th.stateDetail, count: 0, names: [], top: topLine(th), waitsOn: w?.cls, sample: th };
      map.set(key, g);
    }
    g.count++;
    g.names.push(th.name);
    const p = namePattern(th.name);
    if (!g.name.split(' / ').includes(p) && g.name.split(' / ').length < 3) g.name += ` / ${p}`;
  }
  // Problems first: JVM housekeeping last, then BLOCKED before others, then by size.
  const jvm = (g: ThreadGroup) => (g.names.every((n) => JVM_THREAD.test(n)) ? 1 : 0);
  return [...map.values()].sort((a, b) => jvm(a) - jvm(b) || b.count - a.count || stateRank(a.state) - stateRank(b.state));
}
const stateRank = (s: TState) => ['BLOCKED', 'RUNNABLE', 'WAITING', 'TIMED_WAITING'].indexOf(s) + 1 || 9;

/** First user frame (or the first frames) joined with arrows, most specific last. */
function topLine(th: JThread): string {
  if (!th.frames.length) return '';
  const firstUser = th.frames.findIndex((f) => !isFramework(f));
  const picks = th.frames.slice(0, 3).map(shortMethod);
  if (firstUser > 2) picks.push('…', shortMethod(th.frames[firstUser]));
  return picks.reverse().join(' → ');
}

/** Threads that look the same (same name, same state, same stack) in every dump. */
export function stuckAcross(dumps: ThreadDump[]): Set<string> {
  if (dumps.length < 2) return new Set();
  const sig = (th: JThread) => `${th.state}|${th.frames.slice(0, 8).map(frameMethod).join('|')}`;
  const first = dumps[0].threads.filter((t) => !t.vm && (t.state === 'BLOCKED' || t.state === 'WAITING' || t.state === 'RUNNABLE' || t.state === 'TIMED_WAITING'));
  const out = new Set<string>();
  for (const th of first) {
    const s = sig(th);
    if (dumps.slice(1).every((d) => d.threads.some((x) => x.name === th.name && sig(x) === s))) out.add(th.name);
  }
  return out;
}

/** Idle-looking stacks that are normal (event loops, pool workers waiting for work, sleepers). */
export function isIdle(g: ThreadGroup): boolean {
  const t = g.sample.frames.slice(0, 6).map(frameMethod).join(' ');
  if (g.state === 'TIMED_WAITING' && /Thread\.sleep/.test(t)) return true;
  return /EPoll(?:Array)?Wrapper\.epollWait|EPoll\.wait|KQueue|WindowsSelectorImpl|SelectorImpl\.(?:lockAndDoSelect|select)|Net\.accept|ServerSocket|socketAccept|ThreadPoolExecutor\.getTask|ScheduledThreadPoolExecutor\$DelayedWorkQueue\.take|LinkedBlockingQueue\.take|ArrayBlockingQueue\.take|SynchronousQueue|ForkJoinPool\.(?:awaitWork|runWorker)|Reference\.waitForReferencePendingList|ReferenceQueue\.remove|Object\.wait.*Reference|CleanerImpl|Finalizer|TimerThread\.mainLoop|DelayQueue\.take|ConsumerNetworkClient|Selector\.select|NioEventLoop\.run|EventLoop|AbstractQueuedSynchronizer\$ConditionObject\.await.*(?:getTask|take|poll)/.test(t + ' ' + g.sample.frames.slice(0, 12).map(frameMethod).join(' '));
}

export interface Finding { level: 'bad' | 'warn' | 'ok'; title: string; detail: string }

export interface ThreadReport {
  dumps: number;
  at?: string;
  jvm?: string;
  total: number;
  byState: Record<string, number>;
  deadlocks: Deadlock[];
  groups: ThreadGroup[];
  /** Names stuck across all dumps (only with 2+ dumps). */
  stuck: string[];
  findings: Finding[];
  /** Busy RUNNABLE threads by CPU time, when the JDK prints cpu=. */
  hotCpu: { name: string; cpuMs: number; top: string }[];
}

/** Analyse one or several dumps of the same process (the last dump is the one shown). */
export function analyzeThreads(dumps: ThreadDump[]): ThreadReport {
  const d = dumps[dumps.length - 1];
  const java = d.threads.filter((t) => !t.vm);
  const byState: Record<string, number> = {};
  for (const t of java) byState[t.state] = (byState[t.state] ?? 0) + 1;
  const deadlocks = findDeadlocks(d);
  const groups = groupThreads(d);
  const stuck = stuckAcross(dumps);
  for (const g of groups) g.stuck = dumps.length > 1 ? g.names.filter((n) => stuck.has(n)).length : undefined;

  const findings: Finding[] = [];
  for (const dl of deadlocks) {
    const chain = dl.threads.map((t) => `${t.name} 等 ${shortLock(t.waitsFor)}（被 ${t.heldBy} 拿着）`).join('；');
    findings.push({ level: 'bad', title: `发现死锁：${dl.threads.length} 个线程互相等锁`, detail: `${chain}。这几个线程永远不会醒，拿着的锁和连接也不会还。` });
  }
  // Big piles on the same stack that aren't idle workers.
  for (const g of groups) {
    if (g.count < 5 || isIdle(g)) continue;
    if (g.state !== 'BLOCKED' && g.state !== 'WAITING' && g.state !== 'TIMED_WAITING') continue;
    const what = pileReason(g);
    const still = g.stuck !== undefined ? (g.stuck === g.count ? `，${dumps.length} 份 dump 里一个都没动` : g.stuck ? `，其中 ${g.stuck} 个在 ${dumps.length} 份 dump 里都没动` : '，但每份 dump 里在变化，可能只是高峰') : '';
    findings.push({ level: g.state === 'BLOCKED' || (g.stuck ?? 0) > 0 ? 'bad' : 'warn', title: `${g.count} 个线程卡在同一处${what ? `：${what}` : ''}`, detail: `都停在 ${g.top}${g.waitsOn ? `，等 ${g.waitsOn}` : ''}${still}。` });
    if (findings.length > 6) break;
  }
  // Long-running RUNNABLE with user code at the top across all dumps.
  if (dumps.length > 1) {
    const runStuck = java.filter((t) => t.state === 'RUNNABLE' && stuck.has(t.name) && t.frames.length && !isIdleFrames(t.frames));
    if (runStuck.length) findings.push({ level: 'warn', title: `${runStuck.length} 个线程一直在跑同一段代码`, detail: `${runStuck.slice(0, 3).map((t) => `${t.name}（${shortMethod(t.frames[0])}）`).join('、')}${runStuck.length > 3 ? ' 等' : ''}：${dumps.length} 份 dump 栈都一样，可能是死循环、慢 SQL 或网络读没有超时。` });
  }
  if ((byState.BLOCKED ?? 0) >= 20 && !findings.some((f) => /BLOCKED|锁/.test(f.title))) findings.push({ level: 'warn', title: `${byState.BLOCKED} 个线程在等锁（BLOCKED）`, detail: '锁竞争很重，看下面 BLOCKED 的分组是在抢哪把锁。' });
  if (java.length > 1500) findings.push({ level: 'warn', title: `线程很多：${java.length} 个`, detail: '可能有线程池没设上限或者线程泄漏，看数量最多的分组是谁创建的。' });
  if (!findings.length) findings.push({ level: 'ok', title: '没发现死锁和大量卡住的线程', detail: dumps.length > 1 ? `${dumps.length} 份 dump 对比过，线程在正常流动。` : '只有一份 dump，看不出线程是否一直卡着；建议间隔几秒再采两份对比。' });

  // Busy threads worth naming: real Java stack, user or framework code, not JVM housekeeping, not trivial.
  const hotCpu = java.filter((t) => t.cpuMs !== undefined && t.cpuMs >= 1000 && t.state === 'RUNNABLE' && t.frames.length > 0 && !isIdleFrames(t.frames) && !JVM_THREAD.test(t.name))
    .sort((a, b) => b.cpuMs! - a.cpuMs!).slice(0, 5).map((t) => ({ name: t.name, cpuMs: t.cpuMs!, top: t.frames[0] ? shortMethod(t.frames[0]) : '' }));
  return { dumps: dumps.length, at: d.at, jvm: d.jvm, total: java.length, byState, deadlocks, groups, stuck: [...stuck], findings, hotCpu };
}

/** JVM's own threads: never the cause, shown last. */
export const JVM_THREAD = /^(?:Signal Dispatcher|Attach Listener|Service Thread|Monitor Deflation Thread|Notification Thread|Reference Handler|Finalizer|Common-Cleaner|C[12] CompilerThread\d*|Sweeper thread|DestroyJavaVM|Low Memory Detector|process reaper|JFR .*|VM Periodic Task Thread|G1 .*|GC Thread.*|VM Thread)$/;
const isIdleFrames = (frames: string[]) => /epollWait|EPoll\.wait|socketAccept|Net\.accept|SelectorImpl|WindowsSelectorImpl|Reference\.waitForReferencePendingList|KQueue|Net\.poll|NioSocketImpl\.(?:accept|timedAccept)/.test(frames.slice(0, 5).join(' '));
/** "java.lang.Object@0x000000062463a0b8" → "Object@…63a0b8" */
export const shortLock = (s: string) => s.replace(/^(?:.*\.)?([\w$]+)@0x0*([0-9a-f]+)$/i, (_m, c, a) => `${c}@${a.length > 6 ? '…' + a.slice(-6) : '0x' + a}`);

function pileReason(g: ThreadGroup): string {
  const t = g.sample.frames.slice(0, 15).map(frameMethod).join(' ');
  if (/HikariPool\.getConnection|ConcurrentBag\.borrow|DruidDataSource\.(?:getConnection|takeLast|pollLast)|GenericObjectPool\.borrowObject.*(?:jdbc|sql)|PooledDataSource\.popConnection/i.test(t)) return '数据库连接池取不到连接';
  if (/GenericObjectPool\.borrowObject|JedisPool|LettucePool|RedisTemplate|lettuce.*await/.test(t)) return 'Redis 连接池取不到连接';
  if (/PoolingHttpClientConnectionManager|AbstractConnPool\.getPoolEntryBlocking|okhttp3.*ConnectionPool/.test(t)) return 'HTTP 连接池取不到连接';
  if (/SocketInputStream\.socketRead|NioSocketImpl\.(?:read|park)|SocketDispatcher\.read|sun\.nio\.ch\.Net\.poll/.test(t)) return '在等网络返回（读 socket）';
  if (/FileOutputStream\.writeBytes|RandomAccessFile\.write|FileDispatcherImpl\.write/.test(t)) return '在写文件（磁盘慢或满？）';
  if (/ch\.qos\.logback|log4j|AsyncAppender|OutputStreamAppender|ConsoleAppender/.test(t)) return '卡在写日志';
  if (/KafkaProducer\.(?:send|waitOnMetadata)|RecordAccumulator\.append|BufferPool\.allocate/.test(t)) return 'Kafka 发送卡住（缓冲区满或连不上）';
  if (/FutureTask\.(?:get|awaitDone)|CompletableFuture\.(?:get|join)|CountDownLatch\.await/.test(t)) return '在等别的线程的结果';
  if (g.state === 'BLOCKED') return `抢同一把锁（${g.waitsOn ?? 'synchronized'}）`;
  if (/ReentrantLock|ReentrantReadWriteLock|AbstractQueuedSynchronizer\.acquire/.test(t)) return `抢同一把锁（${g.waitsOn ?? 'ReentrantLock'}）`;
  return '';
}

// ---------------------------------------------------------------- hs_err

export type CrashKind = 'native' | 'jvm' | 'oom' | 'stackoverflow' | 'java' | 'unknown';

export interface HsErr {
  kind: CrashKind;
  /** One-line verdict. */
  title: string;
  /** Why we think so / what to check. */
  detail: string;
  signal?: string;
  address?: string;
  /** "# C  [libfoo.so+0x12]  bar()+0x4" */
  problematicFrame?: string;
  /** Library (or jvm.dll / libjvm.so) of the problematic frame. */
  library?: string;
  thread?: string;
  threadState?: string;
  javaFrames: string[];
  nativeFrames: string[];
  jre?: string;
  vm?: string;
  gc?: string;
  commandLine?: string;
  jvmArgs?: string;
  time?: string;
  elapsed?: string;
  host?: string;
  os?: string;
  memory?: string;
  heap?: string;
  /** OOM detail lines ("Native memory allocation (mmap) failed to map …"). */
  oom?: string;
  pid?: string;
}

export function parseHsErr(text: string): HsErr {
  const t = text.replace(/\r\n?/g, '\n');
  const g = (re: RegExp) => re.exec(t)?.[1]?.trim();
  const r: HsErr = { kind: 'unknown', title: '', detail: '', javaFrames: [], nativeFrames: [] };
  const sig = /^#\s+(SIG\w+|EXCEPTION_\w+)\s*\((0x[0-9a-f]+)\)\s*at pc=(0x[0-9a-f]+),\s*pid=(\d+),\s*tid=(\d+)/m.exec(t);
  if (sig) { r.signal = `${sig[1]} (${sig[2]})`; r.pid = sig[4]; }
  r.oom = g(/^#\s+((?:Native memory allocation|There is insufficient memory|Out of Memory Error|java\.lang\.OutOfMemoryError)[^\n]*)/m);
  const pf = /^# Problematic frame:\s*\n#\s*(.+)$/m.exec(t);
  if (pf) {
    r.problematicFrame = pf[1].trim();
    r.library = /\[([^\]+]+)/.exec(pf[1])?.[1];
  }
  r.jre = g(/^# JRE version:\s*(.+)$/m);
  r.vm = g(/^# Java VM:\s*(.+)$/m);
  r.gc = /\b(g1|parallel|serial|cms|z|shenandoah|epsilon) gc\b/i.exec(r.vm ?? '')?.[1]?.toUpperCase().replace(/^(\w+)$/, '$1 GC');
  r.commandLine = g(/^Command Line:\s*(.+)$/m) ?? g(/^java_command:\s*(.+)$/m);
  r.jvmArgs = g(/^jvm_args:\s*(.+)$/m);
  r.time = g(/^Time:\s*(.+?)(?:\s+elapsed time:.*)?$/m) ?? g(/^time:\s*(.+)$/m);
  r.elapsed = g(/elapsed time:\s*([^\n]+)$/m);
  r.host = g(/^Host:\s*(.+)$/m);
  r.os = g(/^OS:\s*(?:\n\s*)?([^\n]+)/m);
  r.memory = g(/^Memory:\s*(.+)$/m);
  const th = /^Current thread \([^)]*\):\s*(\w+)\s+"([^"]+)"\s*\[([^\],]+)/m.exec(t);
  if (th) { r.thread = th[2]; r.threadState = th[3].trim(); }
  else if (/^Current thread is native thread/m.test(t)) r.thread = '本地线程（非 Java 线程）';
  const heapM = /^Heap:\s*\n([\s\S]*?)(?:\n\n|\n[A-Z])/m.exec(t);
  if (heapM) r.heap = heapM[1].split('\n').slice(0, 3).map((l) => l.trim()).filter(Boolean).join('；');
  const block = (head: RegExp) => {
    const m = head.exec(t);
    if (!m) return [];
    const out: string[] = [];
    for (const l of t.slice(m.index + m[0].length).split('\n').slice(1)) {
      if (!l.trim() || /^(?:The last pc|Java frames|siginfo|Registers|Native frames|---)/.test(l)) break;
      if (/^[jJvVCA]\s|^Vv?\s|^\.\.\./.test(l)) out.push(l.trimEnd());
    }
    return out;
  };
  r.nativeFrames = block(/^Native frames:[^\n]*$/m);
  r.javaFrames = block(/^Java frames:[^\n]*$/m);
  const lib = (r.library ?? '').toLowerCase();
  const pfKind = r.problematicFrame?.charAt(0);
  const lastJava = r.javaFrames.find((f) => /^[jJ]\s/.test(f) && !/^[jJ]\s+(?:java|jdk|sun)\./.test(f)) ?? r.javaFrames.find((f) => /^[jJ]\s/.test(f));
  const caller = lastJava ? lastJava.replace(/^[jJ]\s+/, '').replace(/\(.*$/, '').replace(/\+\d+.*$/, '') : undefined;
  const userCaller = r.javaFrames.map((f) => f.replace(/^[jJ]\s+/, '')).find((f) => !isFramework(f) && /^[\w$.]+/.test(f))?.replace(/\(.*$/, '');
  const writeAddr = /(?:writing|reading) address (0x[0-9a-f]+)|si_addr[=:]\s*(0x[0-9a-f]+)/i.exec(t);
  if (writeAddr) r.address = writeAddr[1] ?? writeAddr[2];
  const nullish = r.address && /^0x0*[0-9a-f]{1,4}$/i.test(r.address);

  if (r.oom || /OutOfMemoryError|mmap\) failed|insufficient memory/i.test(r.oom ?? '')) {
    r.kind = 'oom';
    const native = /Native memory|mmap|insufficient memory|malloc/i.test(r.oom ?? '');
    r.title = native ? '系统内存不够，JVM 申请本地内存失败' : 'Java 堆内存用完（OutOfMemoryError）';
    r.detail = native
      ? `${r.oom}。不是 -Xmx 不够，是整台机器（或容器）的内存 / 交换区不够了，或者进程数、mmap 数到了上限。查 free -m、ulimit -a，容器里看内存限制。`
      : `${r.oom}。看「内存」页的类直方图找占用最大的类；如果 full GC 后堆一直降不下来，就是有对象没释放。`;
  } else if (/StackOverflowError|stack overflow/i.test(t.slice(0, 3000))) {
    r.kind = 'stackoverflow';
    r.title = '线程栈溢出';
    r.detail = '通常是递归太深（或无限递归），也可能是 -Xss 设得太小。看 Java 帧里反复出现的方法。';
  } else if (pfKind === 'C' || (pfKind !== 'V' && lib && !/jvm\.(?:dll|so)|libjvm/.test(lib))) {
    r.kind = 'native';
    r.title = '本地库崩溃，不是 Java 代码的问题';
    r.detail = `崩在 ${r.library ?? '本地代码'} 里${r.signal ? `，信号 ${r.signal.split(' ')[0]}` : ''}${nullish ? '（访问了空指针附近的地址）' : ''}。${userCaller ? `调用它的是 ${userCaller}。` : caller ? `最后执行的 Java 方法是 ${caller}。` : ''}常见原因：传给本地库的数据不对（长度、已释放的对象），或者这个 so 和系统 glibc / JDK 版本不匹配。`;
  } else if (pfKind === 'V' || /jvm\.(?:dll|so)|libjvm/.test(lib)) {
    const unsafe = r.javaFrames.some((f) => /Unsafe\.(?:put|get|copy|set)/.test(f));
    r.kind = 'jvm';
    if (unsafe) {
      r.title = '通过 Unsafe 写了非法内存';
      r.detail = `出错帧在 JVM 里，但 Java 侧正在调 Unsafe（${userCaller ?? caller ?? '用户代码'}）${r.address ? `，${nullish ? '访问的地址接近 0（空指针）' : `地址 ${r.address}`}` : ''}。是调用方传了错误地址，不是 JVM 的 bug。常见于 Netty、直接内存、序列化库。`;
    } else {
      r.title = 'JVM 自身崩溃';
      r.detail = `出错帧在 ${r.library ?? 'JVM'} 里${r.threadState ? `，线程状态 ${r.threadState}` : ''}。${/(?:Compiler|C1|C2)\s*Thread/i.test(r.thread ?? '') ? 'JIT 编译线程崩溃，多半是 JDK 的 bug：升级到同版本最新小版本，或临时 -XX:CompileCommand=exclude 掉出问题的方法。' : /GC|G1|Parallel|ZGC|Concurrent/i.test(r.thread ?? '') ? 'GC 线程崩溃：可能是 JDK 的 bug，也可能是内存条 / 本地代码写坏了堆。先升级 JDK 小版本。' : '可能是 JDK 的 bug（升级同版本最新小版本），也可能是本地代码 / Unsafe 写坏了内存。'}`;
    }
  } else if (pfKind === 'J' || pfKind === 'j') {
    r.kind = 'java';
    r.title = '崩在编译后的 Java 代码里';
    r.detail = `出错帧是 Java 方法${caller ? ` ${caller}` : ''}，这通常是 JIT 编译出的代码有问题（JDK 的 bug），升级 JDK 小版本；或者有本地代码写坏了内存。`;
  } else {
    r.title = 'JVM 崩溃';
    r.detail = '没找到出错帧，看下面的原始信息。';
  }
  return r;
}

/** Same crash repeated? Compare the problematic frame library + function of several hs_err files. */
export function crashSignature(h: HsErr): string {
  return `${h.kind}|${h.library ?? ''}|${(h.problematicFrame ?? '').replace(/\+0x[0-9a-f]+/gi, '').replace(/\s+/g, ' ').trim()}`;
}

// ---------------------------------------------------------------- jmap -histo

export interface HistoRow { rank: number; instances: number; bytes: number; cls: string; module?: string }
export interface Histo { rows: HistoRow[]; totalInstances?: number; totalBytes?: number }

export function parseHisto(text: string): Histo {
  const rows: HistoRow[] = [];
  let totalInstances: number | undefined, totalBytes: number | undefined;
  for (const l of text.replace(/\r/g, '').split('\n')) {
    const m = /^\s*(\d+):\s+(\d+)\s+(\d+)\s+(\S+)(?:\s+\(([^)]*)\))?/.exec(l);
    if (m) { rows.push({ rank: +m[1], instances: +m[2], bytes: +m[3], cls: prettyClass(m[4]), module: m[5] }); continue; }
    const t = /^Total\s+(\d+)\s+(\d+)/.exec(l);
    if (t) { totalInstances = +t[1]; totalBytes = +t[2]; }
  }
  return { rows, totalInstances, totalBytes: totalBytes ?? rows.reduce((s, r) => s + r.bytes, 0) };
}

/** JVM descriptors to Java names: "[B" → "byte[]", "[Ljava.lang.Object;" → "Object[]". */
export function prettyClass(c: string): string {
  const prim: Record<string, string> = { B: 'byte', C: 'char', I: 'int', J: 'long', S: 'short', Z: 'boolean', F: 'float', D: 'double' };
  let dims = 0;
  let s = c;
  while (s.startsWith('[')) { dims++; s = s.slice(1); }
  if (!dims) return c;
  const base = prim[s] ?? (s.startsWith('L') && s.endsWith(';') ? s.slice(1, -1) : s);
  return base + '[]'.repeat(dims);
}

export interface HistoReport { top: HistoRow[]; totalBytes: number; findings: Finding[] }

const JDK_CLS = /^(?:java\.|javax\.|jdk\.|sun\.|com\.sun\.|byte|char|int|long|short|boolean|float|double|Object|\[)/;

export function analyzeHisto(h: Histo): HistoReport {
  const total = h.totalBytes || 1;
  const findings: Finding[] = [];
  const user = h.rows.filter((r) => !JDK_CLS.test(r.cls) && !isFramework(r.cls));
  const bigUser = user.filter((r) => r.bytes / total > 0.05).slice(0, 3);
  for (const r of bigUser) findings.push({ level: r.bytes / total > 0.2 ? 'bad' : 'warn', title: `${shortCls(r.cls)} 占了 ${pct(r.bytes / total)}`, detail: `${fmtCount(r.instances)} 个实例，共 ${fmtBytes(r.bytes)}。这是业务自己的类，数量和业务量对不上的话，多半是被缓存 / 静态集合 / 监听器一直引用着。` });
  const byteArr = h.rows.find((r) => r.cls === 'byte[]');
  if (byteArr && byteArr.bytes / total > 0.4) findings.push({ level: 'warn', title: `byte[] 占了 ${pct(byteArr.bytes / total)}`, detail: '一般是字符串内容、网络 / 文件缓冲区或图片数据。看是否有大报文、大文件一次性读进内存，或缓冲区没复用。' });
  if (!findings.length) findings.push({ level: 'ok', title: '没有明显占内存的业务类', detail: '占用最多的都是 JDK 自己的类（字符串、数组、集合）。要确认是否泄漏，看 GC 日志里 full GC 之后堆能不能降下来。' });
  return { top: h.rows.slice(0, 15), totalBytes: total, findings };
}

const shortCls = (c: string) => c.split('.').pop() ?? c;
export const pct = (x: number) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`;
export function fmtBytes(b: number): string {
  const u = ['B', 'K', 'M', 'G', 'T'];
  let i = 0;
  let v = b;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)}${u[i]}`;
}
export const fmtCount = (n: number) => (n >= 1e8 ? `${(n / 1e8).toFixed(1)} 亿` : n >= 1e4 ? `${(n / 1e4).toFixed(n >= 1e6 ? 0 : 1)} 万` : String(n));

// ---------------------------------------------------------------- GC logs

export interface GcEvent {
  /** Seconds since JVM start. */
  t: number;
  /** Wall clock if printed. */
  wall?: string;
  full: boolean;
  /** "Pause Young (Normal) (G1 Evacuation Pause)" / "Full GC (Allocation Failure)" */
  kind: string;
  beforeMb: number;
  afterMb: number;
  capMb?: number;
  pauseMs: number;
}

/** Unified (JDK 9+) and legacy (JDK 8 -XX:+PrintGCDetails / -verbose:gc) formats. */
export function parseGc(text: string): GcEvent[] {
  const out: GcEvent[] = [];
  const toMb = (n: string, u: string) => { const v = +n; const k = u.toUpperCase(); return k === 'G' ? v * 1024 : k === 'K' ? v / 1024 : k === 'B' ? v / 1048576 : v; };
  for (const raw of text.replace(/\r/g, '').split('\n')) {
    // [12.345s][info][gc] GC(3) Pause Young (Normal) (G1 Evacuation Pause) 24M->4M(256M) 3.123ms
    // Decorations vary ([uptime], [time][uptime], [level][tags] in any order), so take them apart separately.
    const m = /GC\(\d+\)\s+(Pause .*?)\s+(\d+(?:\.\d+)?)([KMGB])->(\d+(?:\.\d+)?)([KMGB])\((\d+(?:\.\d+)?)([KMGB])\)\s+([\d.]+)ms\s*$/.exec(raw);
    if (m && raw.startsWith('[')) {
      const up = /\[(\d+(?:\.\d+)?)s\]/.exec(raw);
      const wall = /\[(\d{4}-\d{2}-\d{2}T[\d:.]+[+-]\d{2}:?\d{2})\]/.exec(raw);
      out.push({ t: up ? +up[1] : NaN, wall: wall?.[1], full: /^Pause Full/.test(m[1]), kind: m[1].trim(), beforeMb: toMb(m[2], m[3]), afterMb: toMb(m[4], m[5]), capMb: toMb(m[6], m[7]), pauseMs: +m[8] });
      continue;
    }
    // ZGC/Shenandoah: "GC(5) Garbage Collection (Allocation Rate) 1024M(25%)->512M(12%)"
    const z = /^\[(?:[^\]]*\]\[)*?([\d.]+)s\].*?GC\(\d+\)\s+(Garbage Collection \([^)]*\)|Major Collection \([^)]*\)|Minor Collection \([^)]*\))\s+(\d+)([KMG])\(\d+%\)->(\d+)([KMG])\(\d+%\)/.exec(raw);
    if (z) { out.push({ t: +z[1], full: /Major/.test(z[2]), kind: z[2], beforeMb: toMb(z[3], z[4]), afterMb: toMb(z[5], z[6]), pauseMs: 0 }); continue; }
    // JDK 8: 2026-12-04T09:50:25.123+0800: 12.345: [Full GC (Ergonomics) [PSYoungGen: …] 523264K->412K(1005056K), …, 0.0123 secs]
    const l = /^(?:([\d-]+T[\d:.]+[+-]\d+):\s*)?([\d.]+):\s*\[(Full GC|GC)\s*(\([^)]*\))?.*?(\d+)K->(\d+)K\((\d+)K\)(?:,\s*\[Metaspace[^\]]*\])?,\s*([\d.]+)\s*secs\]/.exec(raw);
    if (l) out.push({ t: +l[2], wall: l[1], full: l[3] === 'Full GC', kind: `${l[3]}${l[4] ? ' ' + l[4] : ''}`, beforeMb: +l[5] / 1024, afterMb: +l[6] / 1024, capMb: +l[7] / 1024, pauseMs: +l[8] * 1000 });
  }
  // Logs decorated with wall time only: use seconds since the first event.
  if (out.some((e) => Number.isNaN(e.t))) {
    const t0 = out.find((e) => e.wall) ? Date.parse(out.find((e) => e.wall)!.wall!) : NaN;
    out.forEach((e, i) => { if (Number.isNaN(e.t)) e.t = e.wall && !Number.isNaN(t0) ? (Date.parse(e.wall) - t0) / 1000 : i; });
  }
  return out;
}

export interface GcReport {
  events: number;
  fulls: number;
  spanS: number;
  totalPauseMs: number;
  maxPauseMs: number;
  maxPauseKind?: string;
  /** Heap after each full GC (MB), the series that tells if memory is leaking. */
  afterFull: { t: number; mb: number }[];
  capMb?: number;
  /** Fraction of wall time spent paused. */
  pauseRatio: number;
  findings: Finding[];
}

export function analyzeGc(ev: GcEvent[]): GcReport {
  const fulls = ev.filter((e) => e.full);
  const span = ev.length ? Math.max(0.001, ev[ev.length - 1].t - ev[0].t) : 0;
  const totalPause = ev.reduce((s, e) => s + e.pauseMs, 0);
  const max = ev.reduce<GcEvent | undefined>((a, e) => (!a || e.pauseMs > a.pauseMs ? e : a), undefined);
  const cap = ev.filter((e) => e.capMb).pop()?.capMb;
  const afterFull = fulls.map((e) => ({ t: e.t, mb: e.afterMb }));
  const findings: Finding[] = [];
  // Pause share only means something over a real stretch of time (a lone event spans ~0 s).
  const ratio = ev.length >= 5 && span >= 10 ? Math.min(1, totalPause / 1000 / span) : 0;
  // Leak: after-full-GC heap trends up and the last ones are near the cap.
  if (afterFull.length >= 3) {
    const first = afterFull[0].mb, last = afterFull[afterFull.length - 1].mb;
    const rising = afterFull.slice(1).filter((x, i) => x.mb >= afterFull[i].mb * 0.98).length >= Math.ceil((afterFull.length - 1) * 0.7);
    const nearCap = cap ? last / cap > 0.85 : false;
    if ((rising && last > first * 1.3) || nearCap) {
      findings.push({ level: 'bad', title: nearCap ? `full GC 之后堆仍占 ${pct(last / cap!)}：内存不够或在泄漏` : `像是在漏：${afterFull.length} 次 full GC 之后堆没降下来`, detail: `full GC 后剩下的从 ${fmtBytes(first * 1048576)} 涨到 ${fmtBytes(last * 1048576)}${cap ? `（上限 ${fmtBytes(cap * 1048576)}）` : ''}。回收不掉的对象一直在增加，看「内存」页的类直方图是哪个类。` });
    }
  }
  // Full GCs getting closer together.
  if (fulls.length >= 4) {
    const gaps = fulls.slice(1).map((e, i) => e.t - fulls[i].t);
    const half = Math.floor(gaps.length / 2);
    const early = avg(gaps.slice(0, half)), late = avg(gaps.slice(half));
    if (late < early * 0.6) findings.push({ level: 'warn', title: 'full GC 越来越频繁', detail: `间隔从平均 ${fmtSec(early)} 缩短到 ${fmtSec(late)}，内存压力在变大。` });
  }
  if (ratio > 0.1) findings.push({ level: ratio > 0.3 ? 'bad' : 'warn', title: `${pct(ratio)} 的时间在 GC 停顿`, detail: `日志覆盖 ${fmtSec(span)}，停顿共 ${fmtSec(totalPause / 1000)}。应用大部分时间在等 GC，请求会明显变慢。` });
  if (max && max.pauseMs > 1000) findings.push({ level: 'warn', title: `最长一次停顿 ${fmtSec(max.pauseMs / 1000)}`, detail: `${max.kind}，这期间所有请求都停住。full GC 太慢考虑加大堆或换 G1 / ZGC 并调整参数。` });
  if (!findings.length) findings.push({ level: 'ok', title: 'GC 正常', detail: fulls.length ? `${fulls.length} 次 full GC，回收后堆能降下来，停顿占比 ${pct(ratio)}。` : `没有 full GC，停顿占比 ${pct(ratio)}。` });
  return { events: ev.length, fulls: fulls.length, spanS: span, totalPauseMs: totalPause, maxPauseMs: max?.pauseMs ?? 0, maxPauseKind: max?.kind, afterFull, capMb: cap, pauseRatio: ratio, findings };
}
const avg = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : 0);
export function fmtSec(s: number): string {
  if (s < 1) return `${Math.round(s * 1000)} 毫秒`;
  if (s < 120) return `${s.toFixed(s < 10 ? 1 : 0)} 秒`;
  if (s < 7200) return `${Math.round(s / 60)} 分钟`;
  if (s < 172800) return `${(s / 3600).toFixed(1)} 小时`;
  return `${(s / 86400).toFixed(1)} 天`;
}

// ---------------------------------------------------------------- exceptions

export interface ExcLink { cls: string; message: string; frames: string[]; /** frames elided as "... N more" */ more: number }
export interface ExcReport { chain: ExcLink[]; root: ExcLink; firstUserFrame?: string; title: string; detail: string }

/** Parse the first exception (with its Caused by chain) in the text. */
export function parseException(text: string): ExcReport | null {
  const lines = text.replace(/\r/g, '').split('\n');
  const chain: ExcLink[] = [];
  let cur: ExcLink | null = null;
  for (const raw of lines) {
    const l = raw.replace(/\s+$/, '');
    const head = /^(?:\s*Caused by:\s*|\s*Suppressed:\s*|(?:.*?Exception in thread "[^"]*"\s+)|(?:^|\s))([a-zA-Z_$][\w$]*(?:\.[\w$]+)+(?:Exception|Error|Throwable|Failure|Fault)\w*)(?::\s*(.*))?$/.exec(l);
    if (head && (l.trimStart().startsWith('Caused by') || !cur || /Exception in thread/.test(l) || (!/^\s+at\s/.test(l) && chain.length === 0))) {
      if (cur && cur.frames.length === 0 && !l.trimStart().startsWith('Caused by')) cur = null;
      cur = { cls: head[1], message: (head[2] ?? '').trim(), frames: [], more: 0 };
      if (!chain.length || l.trimStart().startsWith('Caused by')) chain.push(cur); else { chain.length = 0; chain.push(cur); }
      continue;
    }
    if (!cur) continue;
    const fr = /^\s+at\s+(.+)$/.exec(l);
    if (fr) { cur.frames.push(fr[1]); continue; }
    const more = /^\s+\.\.\.\s+(\d+)\s+(?:more|common frames omitted)/.exec(l);
    if (more) { cur.more = +more[1]; continue; }
  }
  if (!chain.length || !chain.some((c) => c.frames.length)) return null;
  const root = chain[chain.length - 1];
  const userFrame = [...root.frames, ...chain.flatMap((c) => c.frames)].find((f) => !isFramework(f));
  const hint = excHint(root);
  return {
    chain, root, firstUserFrame: userFrame,
    title: `根因：${root.cls.split('.').pop()}${root.message ? `：${root.message.slice(0, 120)}` : ''}`,
    detail: `${chain.length > 1 ? `一共 ${chain.length} 层，最里面一层才是真正的原因。` : ''}${userFrame ? `我们自己的代码最先出现在 ${frameMethod(userFrame)}（${/\(([^)]+)\)/.exec(userFrame)?.[1] ?? ''}）。` : ''}${hint}`,
  };
}

function excHint(e: ExcLink): string {
  const c = e.cls, m = e.message;
  if (/NullPointerException/.test(c)) return m ? '' : '没有详细信息时，加 -XX:+ShowCodeDetailsInExceptionMessages（JDK 14+）能看到是哪个变量为空。';
  if (/OutOfMemoryError/.test(c)) return /Metaspace/.test(m) ? '元空间满了：类加载太多（动态代理 / 脚本引擎 / 热部署），调 -XX:MaxMetaspaceSize 或查类加载泄漏。' : /Direct buffer/.test(m) ? '直接内存满了：Netty / NIO 的 ByteBuffer 没释放，或 -XX:MaxDirectMemorySize 太小。' : /unable to create native thread|new native thread/.test(m) ? '建不了线程：线程数到了系统上限（ulimit -u、容器 pids 限制），或者线程泄漏。' : /GC overhead/.test(m) ? 'GC 一直在跑但回收不了多少：堆基本满了，看类直方图。' : '堆满了：看「内存」页的类直方图和 GC 日志。';
  if (/SocketTimeoutException|ReadTimeout/.test(c + m)) return '对方没有在超时时间内返回：查对方服务是否慢、网络是否丢包，以及超时设置是否合理。';
  if (/ConnectException|Connection refused/.test(c + m)) return '连接被拒绝：对方端口没开、服务没起，或者防火墙拦了。用工具箱的「网络探测」从这台服务器测一下端口。';
  if (/UnknownHostException/.test(c)) return '域名解析失败：查 /etc/hosts 和 DNS 配置。';
  if (/SQLTransientConnectionException|Connection is not available|CannotGetJdbcConnection/.test(c + m)) return '数据库连接池取不到连接：连接被占满了。采一份线程 dump，看是谁拿着连接不还（慢 SQL、事务没提交、死锁）。';
  if (/SQLSyntaxError|BadSqlGrammar/.test(c)) return 'SQL 语法错误或表 / 字段不存在：多半是数据库版本 / 脚本没执行。';
  if (/DuplicateKey|Duplicate entry|unique constraint/i.test(c + m)) return '唯一键冲突：同一条数据插入了两次（重复提交、重试、并发）。';
  if (/ClassNotFoundException|NoClassDefFoundError/.test(c)) return '找不到类：jar 包缺失、版本冲突，或者静态初始化失败（NoClassDefFoundError 时往前找 ExceptionInInitializerError）。';
  if (/NoSuchMethodError|AbstractMethodError|IncompatibleClassChangeError/.test(c)) return 'jar 包版本冲突：编译时和运行时用的依赖版本不一样。查 lib 目录里有没有同一个包的两个版本。';
  if (/StackOverflowError/.test(c)) return '递归太深：看栈里反复出现的方法。';
  if (/SSLHandshakeException|PKIX path|CertificateException/.test(c + m)) return '证书校验失败：对方证书不受信任、过期，或域名不匹配。用工具箱的「证书解析」看一下证书链。';
  if (/RejectedExecutionException/.test(c)) return '线程池满了拒绝任务：任务太多或执行太慢，采一份线程 dump 看池子里的线程在干什么。';
  if (/ConcurrentModificationException/.test(c)) return '遍历集合时被改了：多线程共用了非线程安全的集合，或在 for 循环里删元素。';
  return '';
}

/** Collapse runs of framework frames for display: returns items, either a frame or a fold of N frames. */
export function foldFrames(frames: string[], keepTop = 2): ({ frame: string; mine: boolean } | { fold: string[] })[] {
  const out: ({ frame: string; mine: boolean } | { fold: string[] })[] = [];
  let run: string[] = [];
  const flush = () => {
    if (run.length > 2) out.push({ fold: run });
    else run.forEach((f) => out.push({ frame: f, mine: false }));
    run = [];
  };
  frames.forEach((f, i) => {
    const mine = !isFramework(f);
    if (mine || i < keepTop || i === frames.length - 1) { flush(); out.push({ frame: f, mine }); }
    else run.push(f);
  });
  flush();
  return out;
}

// ---------------------------------------------------------------- report

/** Markdown report for pasting into an issue. */
export function toMarkdown(o: { title: string; facts?: [string, string][]; findings: Finding[]; code?: string; extra?: string }): string {
  const icon = (l: Finding['level']) => (l === 'bad' ? '🔴' : l === 'warn' ? '🟡' : '🟢');
  return [
    `# ${o.title}`,
    '',
    ...o.findings.map((f) => `- ${icon(f.level)} **${f.title}**  \n  ${f.detail}`),
    '',
    ...(o.facts?.length ? ['| 项目 | 内容 |', '| --- | --- |', ...o.facts.map(([k, v]) => `| ${k} | ${v.replace(/\|/g, '\\|')} |`), ''] : []),
    ...(o.extra ? [o.extra, ''] : []),
    ...(o.code ? ['```', o.code, '```', ''] : []),
    `_ShellDeck Java 诊断 · ${new Date().toLocaleString()}_`,
  ].join('\n');
}
