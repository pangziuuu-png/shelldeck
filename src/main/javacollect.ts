/**
 * Java 诊断 · 从服务器采集 (design/v42-java.html figs 2–3). Builds the read-only shell commands and
 * parses their output. No I/O here; api.ts runs them over the connection's SSH.
 *
 * Every command is fixed text plus a validated pid / path: nothing the user types reaches the shell.
 * jstack/jmap/jcmd run with the target JVM's own JDK (found via /proc/<pid>/exe) as the process owner,
 * because attach only works for the same user and a mismatched JDK version.
 */

export interface JavaProc {
  pid: number;
  user: string;
  /** Display name: jar / main class / known middleware. */
  name: string;
  /** Full command line (truncated). */
  cmd: string;
  rssKb: number;
  /** -Xmx in MB when set. */
  xmxMb?: number;
  /** Working directory (for hs_err files). */
  cwd?: string;
  /** java binary of this process. */
  exe?: string;
  /** hs_err_pid*.log files found for this pid (or in its cwd, last 7 days). */
  hsErr: { path: string; size: number; mtime: number }[];
}

/**
 * List Java processes with everything needed to pick one. One script, POSIX sh, works without jps.
 * Output: one block per process between markers, fields as key=value lines.
 */
export const LIST_SCRIPT = [
  'LC_ALL=C; export LC_ALL',
  'for p in $(ps -eo pid=,comm= 2>/dev/null | awk \'$2 ~ /^java/ {print $1}\'); do',
  '  echo "@@PROC $p"',
  '  echo "user=$(ps -o user= -p $p 2>/dev/null | tr -d \' \')"',
  '  echo "rss=$(ps -o rss= -p $p 2>/dev/null | tr -d \' \')"',
  '  echo "exe=$(readlink /proc/$p/exe 2>/dev/null)"',
  '  echo "cwd=$(readlink /proc/$p/cwd 2>/dev/null)"',
  '  printf "cmd="; tr \'\\0\' \' \' < /proc/$p/cmdline 2>/dev/null | cut -c1-2000; echo',
  '  c=$(readlink /proc/$p/cwd 2>/dev/null)',
  '  for f in $(ls -1t "$c"/hs_err_pid*.log /tmp/hs_err_pid*.log 2>/dev/null | head -20); do',
  '    find "$f" -mtime -7 -printf "hserr=%p\\t%s\\t%T@\\n" 2>/dev/null',
  '  done',
  'done',
  'echo "@@END"',
].join('\n');

export function parseProcList(out: string): JavaProc[] {
  const procs: JavaProc[] = [];
  for (const block of out.replace(/\r/g, '').split('@@PROC ').slice(1)) {
    const [head, ...rest] = block.split('\n');
    const pid = Number(head.trim());
    if (!Number.isInteger(pid) || pid <= 0) continue;
    const kv: Record<string, string> = {};
    const hs: JavaProc['hsErr'] = [];
    const seen = new Set<string>();
    for (const l of rest) {
      if (l.startsWith('@@END')) break;
      const i = l.indexOf('=');
      if (i < 0) continue;
      const k = l.slice(0, i), v = l.slice(i + 1);
      if (k === 'hserr') {
        const [p, size, mt] = v.split('\t');
        if (p && !seen.has(p)) { seen.add(p); hs.push({ path: p, size: Number(size) || 0, mtime: Math.round(Number(mt) * 1000) || 0 }); }
      } else kv[k] = v.trim();
    }
    const cmd = kv.cmd ?? '';
    const xmx = /-Xmx(\d+)([kKmMgG]?)\b/.exec(cmd);
    const xmxMb = xmx ? (xmx[2].toLowerCase() === 'g' ? +xmx[1] * 1024 : xmx[2].toLowerCase() === 'k' ? +xmx[1] / 1024 : xmx[2] ? +xmx[1] : +xmx[1] / 1048576) : undefined;
    // Only hs_err files of this pid, or recent ones in its cwd (from an earlier crash of the same service).
    const mine = hs.filter((f) => new RegExp(`hs_err_pid${pid}\\.log$`).test(f.path) || (kv.cwd && f.path.startsWith(kv.cwd + '/')));
    procs.push({ pid, user: kv.user ?? '', name: javaName(cmd), cmd: cmd.slice(0, 600), rssKb: Number(kv.rss) || 0, xmxMb, cwd: kv.cwd || undefined, exe: kv.exe || undefined, hsErr: mine.sort((a, b) => b.mtime - a.mtime) });
  }
  return procs.sort((a, b) => b.rssKb - a.rssKb);
}

/** "java -Xmx2g -jar /opt/app/dpaas-gateway-1.2.jar" → "dpaas-gateway.jar"; main class otherwise. */
export function javaName(cmd: string): string {
  const known = /(nacos|powerjob|xxl-job|seaweed|kafka\.Kafka|zookeeper|elasticsearch|kibana|rocketmq|skywalking|sentinel|seata|logstash|flink|spark|hadoop|hbase|jenkins|tomcat|catalina)/i.exec(cmd);
  const jar = /-jar\s+(?:\S*\/)?([^\s/]+?\.jar)\b/.exec(cmd);
  if (jar) return jar[1].replace(/-\d[\w.-]*(?=\.jar$)/, '');
  const args = cmd.split(/\s+/).slice(1);
  // First arg that isn't an option or an option's value: the main class.
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a) continue;
    if (/^-(?:cp|classpath|p|-module-path|-add-opens|-add-exports)$/.test(a)) { i++; continue; }
    if (a.startsWith('-')) continue;
    if (/^[\w$]+(?:\.[\w$]+)+$/.test(a)) return known && /org\.apache\.catalina/.test(a) ? 'Tomcat' : a;
    if (/^[A-Z][\w$]*$/.test(a)) return a;
  }
  return known ? known[1] : 'java';
}

const USER_RE = /^[a-z_][a-z0-9_.-]{0,31}\$?$/i;
const PATH_RE = /^\/[^\0\n'"`$\\]*$/;

/** Quote a validated value for sh. */
export const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * The JDK tool next to the process's java binary (bin/jstack), falling back to PATH.
 * JRE-only installs have no jstack; `jcmd` is tried as an alternative there.
 */
export function toolCmd(p: Pick<JavaProc, 'exe'>, tool: 'jstack' | 'jmap' | 'jcmd'): string {
  const exe = p.exe && PATH_RE.test(p.exe) ? p.exe : undefined;
  const dir = exe ? exe.replace(/\/java$/, '') : undefined;
  // JDK 8 layout: …/jre/bin/java → tools live in …/bin.
  const cands = dir ? [`${dir}/${tool}`, `${dir.replace(/\/jre\/bin$/, '/bin')}/${tool}`] : [];
  return `$(for t in ${cands.map(q).join(' ')} ; do [ -x "$t" ] && echo "$t" && break; done; command -v ${tool} 2>/dev/null | head -1)`;
}

/** Run as the process owner when we aren't them (attach needs the same uid). */
export function asOwner(p: Pick<JavaProc, 'user'>, me: string, cmd: string): string {
  if (!p.user || p.user === me) return cmd;
  if (!USER_RE.test(p.user)) throw new Error('进程用户名不合法');
  if (me === 'root') return `su -s /bin/sh ${q(p.user)} -c ${q(cmd)}`;
  return `sudo -n -u ${q(p.user)} sh -c ${q(cmd)}`;
}

export type CollectItem = 'threads' | 'histo' | 'flags' | 'hserr' | 'gc';

export interface Step { id: string; label: string; cmd: string; timeoutMs: number; maxBytes: number; kind: 'threads' | 'histo' | 'flags' | 'hserr' | 'gc' }

/** Build the commands for one collection. Thread dumps get their own steps so they can be spaced out. */
export function buildSteps(p: JavaProc, me: string, items: CollectItem[], dumps = 3): Step[] {
  if (!Number.isInteger(p.pid) || p.pid <= 0) throw new Error('进程号不对');
  const pid = String(p.pid);
  const steps: Step[] = [];
  const own = (c: string) => asOwner(p, me, c);
  if (items.includes('threads')) {
    // jstack -l adds ownable synchronizers (j.u.c locks) — needed for lock chains. jcmd Thread.print -l as fallback.
    const js = toolCmd(p, 'jstack'), jc = toolCmd(p, 'jcmd');
    const one = own(`J=${js}; if [ -n "$J" ]; then "$J" -l ${pid}; else C=${jc}; [ -n "$C" ] && "$C" ${pid} Thread.print -l || echo "@@ERR 没有找到 jstack / jcmd（只装了 JRE？）"; fi`);
    for (let i = 1; i <= Math.max(1, Math.min(dumps, 5)); i++) steps.push({ id: `td${i}`, label: `线程 dump ${i}/${dumps}`, cmd: `${one} 2>&1`, timeoutMs: 60000, maxBytes: 32 * 1024 * 1024, kind: 'threads' });
  }
  if (items.includes('histo')) {
    // No ":live" — that forces a full GC on the production JVM.
    steps.push({ id: 'histo', label: '类直方图', cmd: `${own(`J=${toolCmd(p, 'jmap')}; if [ -n "$J" ]; then "$J" -histo ${pid}; else C=${toolCmd(p, 'jcmd')}; [ -n "$C" ] && "$C" ${pid} GC.class_histogram -all || echo "@@ERR 没有找到 jmap / jcmd"; fi`)} 2>&1 | head -60`, timeoutMs: 120000, maxBytes: 2 * 1024 * 1024, kind: 'histo' });
  }
  if (items.includes('flags')) {
    const jc = toolCmd(p, 'jcmd');
    steps.push({ id: 'flags', label: 'JVM 参数和内存', cmd: `${own(`C=${jc}; if [ -n "$C" ]; then echo "@@FLAGS"; "$C" ${pid} VM.flags; echo "@@VERSION"; "$C" ${pid} VM.version; echo "@@HEAP"; "$C" ${pid} GC.heap_info; echo "@@UPTIME"; "$C" ${pid} VM.uptime; else echo "@@ERR 没有找到 jcmd"; fi`)} 2>&1; echo "@@CMDLINE"; tr '\\0' ' ' < /proc/${pid}/cmdline 2>/dev/null | cut -c1-4000; echo; echo "@@STATUS"; grep -E '^(VmRSS|VmSwap|Threads):' /proc/${pid}/status 2>/dev/null`, timeoutMs: 30000, maxBytes: 1024 * 1024, kind: 'flags' });
  }
  if (items.includes('hserr')) {
    for (const f of p.hsErr.slice(0, 3)) {
      if (!PATH_RE.test(f.path) || !/\/hs_err_pid\d+\.log$/.test(f.path)) continue;
      steps.push({ id: `hs:${f.path}`, label: f.path.split('/').pop()!, cmd: `head -c 4000000 ${q(f.path)}`, timeoutMs: 30000, maxBytes: 4 * 1024 * 1024, kind: 'hserr' });
    }
  }
  if (items.includes('gc')) {
    const gc = gcLogPath(p.cmd, p.cwd);
    if (gc) steps.push({ id: 'gc', label: 'GC 日志', cmd: `tail -c 10000000 ${q(gc)} 2>&1`, timeoutMs: 60000, maxBytes: 11 * 1024 * 1024, kind: 'gc' });
  }
  return steps;
}

/** GC log file from -Xlog:gc*:file=… (JDK 9+) or -Xloggc:… (JDK 8). %p / %t patterns can't be resolved; skipped. */
export function gcLogPath(cmd: string, cwd?: string): string | undefined {
  const m = /-Xlog:[^\s]*?:(?:file=)?([^\s:]+\.log[^\s:]*)/.exec(cmd) ?? /-Xloggc:(\S+)/.exec(cmd);
  if (!m) return undefined;
  let p = m[1].replace(/^"|"$/g, '');
  if (/%[pt]/.test(p)) return undefined;
  if (!p.startsWith('/')) { if (!cwd) return undefined; p = `${cwd.replace(/\/$/, '')}/${p}`; }
  return PATH_RE.test(p) ? p : undefined;
}

export interface Flags { flags?: string; version?: string; heap?: string; uptime?: string; cmdline?: string; status?: string }

export function parseFlags(out: string): Flags {
  const r: Flags = {};
  const sec = (name: string) => {
    const m = new RegExp(`@@${name}\\n([\\s\\S]*?)(?=\\n@@|$)`).exec(out.replace(/\r/g, ''));
    return m ? m[1].replace(/^\d+:\n/, '').trim() : undefined;
  };
  r.flags = sec('FLAGS'); r.version = sec('VERSION'); r.heap = sec('HEAP'); r.uptime = sec('UPTIME'); r.cmdline = sec('CMDLINE'); r.status = sec('STATUS');
  return r;
}

/** Turn a failed tool run into a sentence. */
export function explainFailure(out: string, code: number | null): string | undefined {
  const t = out.slice(0, 4000);
  const err = /@@ERR (.+)/.exec(t);
  if (err) return err[1];
  if (/Unable to open socket file|AttachNotSupportedException|target process \d+ doesn't respond|not responding/i.test(t)) return '连不上目标 JVM：用户不一致，或者进程用了 -XX:+DisableAttachMechanism，或者 /tmp 被清理过（.java_pid 文件丢失）';
  if (/well-known file.*is not secure|Permission denied|Operation not permitted/i.test(t)) return '权限不够：需要以进程所属用户执行（当前用户不能 sudo）';
  if (/sudo: a password is required|sudo: a terminal is required/i.test(t)) return '需要 sudo 密码：请用进程所属用户或 root 登录这台服务器再采集';
  if (/No such process|process .* not found|does not exist/i.test(t)) return '进程已经退出了';
  if (/MonitorException|Could not attach|AttachOperationFailed/i.test(t)) return '附加到 JVM 失败：JDK 版本和进程不一致，或者进程在容器里（要在容器里执行）';
  if (code && code !== 0 && !t.trim()) return `命令失败（退出码 ${code}）`;
  return undefined;
}
