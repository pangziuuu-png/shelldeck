/**
 * Read-only host monitoring over SSH, no agent. One fixed shell script (below) prints
 * sections delimited by markers; parseSample() turns them into numbers. Rates (CPU %,
 * network MB/s) need two samples, so rate() diffs the previous raw counters.
 *
 * The script contains no user input. It only reads /proc and runs df / ps / ss (or netstat).
 */

const M = '@@SD@@';
export const MONITOR_SCRIPT = [
  `LC_ALL=C; export LC_ALL`,
  `echo ${M}uname; uname -s; uname -r; uname -n`,
  `echo ${M}os; (. /etc/os-release 2>/dev/null && echo "$PRETTY_NAME") || head -1 /etc/redhat-release 2>/dev/null || echo unknown`,
  `echo ${M}nproc; nproc 2>/dev/null || grep -c ^processor /proc/cpuinfo`,
  `echo ${M}uptime; cat /proc/uptime`,
  `echo ${M}loadavg; cat /proc/loadavg`,
  `echo ${M}stat; head -1 /proc/stat`,
  `echo ${M}meminfo; grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached|SwapTotal|SwapFree):' /proc/meminfo`,
  `echo ${M}netdev; tail -n +3 /proc/net/dev`,
  `echo ${M}df; df -P -k -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null || df -P -k`,
  `echo ${M}dfi; df -P -i -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null || df -P -i`,
  `echo ${M}ps; ps -eo pid=,pcpu=,rss=,comm=,args= --sort=-pcpu 2>/dev/null | head -12`,
  `echo ${M}psmem; ps -eo pid=,pcpu=,rss=,comm=,args= --sort=-rss 2>/dev/null | head -12`,
  `echo ${M}sockstat; cat /proc/net/sockstat 2>/dev/null`,
  `echo ${M}tcpstates; (ss -tan 2>/dev/null || netstat -tan 2>/dev/null) | awk 'NR>1{print $1}' | sort | uniq -c`,
  `echo ${M}listen; ss -tlnpH 2>/dev/null || netstat -tlnp 2>/dev/null | tail -n +3`,
  `echo ${M}estab; ss -tnH state established 2>/dev/null | awk '{print $3}' | sed 's/.*[:.]//' | sort | uniq -c`,
  `echo ${M}end`,
].join('\n');

export interface Proc { pid: number; cpu: number; rssKb: number; name: string }
export interface Disk { mount: string; dev: string; sizeKb: number; usedKb: number; availKb: number; pct: number; inodePct?: number }
export interface Listen { port: number; proto: string; addr: string; proc?: string; conns?: number }

/** Raw cumulative counters kept between samples to compute rates. */
export interface RawCounters { at: number; cpuTotal: number; cpuIdle: number; net: Record<string, { rx: number; tx: number }> }

export interface Sample {
  ok: true;
  at: number;
  host: { name: string; os: string; kernel: string; cores: number; uptimeSec: number };
  load: [number, number, number];
  /** % since the previous sample; undefined on the very first sample. */
  cpuPct?: number;
  mem: { totalKb: number; availKb: number; usedPct: number; swapTotalKb: number; swapUsedKb: number };
  /** Bytes/sec per interface since the previous sample (non-loopback, non-virtual first). */
  net: { iface: string; rxBps?: number; txBps?: number }[];
  disks: Disk[];
  procsCpu: Proc[];
  procsMem: Proc[];
  tcp: { total: number; estab: number; timeWait: number };
  listen: Listen[];
  raw: RawCounters;
}
export interface Unsupported { ok: false; reason: string }

function sections(out: string): Map<string, string[]> {
  const m = new Map<string, string[]>();
  let cur = '';
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith(M)) { cur = line.slice(M.length).trim(); m.set(cur, []); continue; }
    if (cur) m.get(cur)!.push(line);
  }
  return m;
}
const num = (s: string | undefined) => { const n = Number(s); return Number.isFinite(n) ? n : 0; };

/** Name a process: Java/Python/Node show the app they run (nacos, powerjob, …), not just "java". */
export function procName(comm: string, args: string): string {
  const base = comm.trim();
  if (/^(java|python\d?|node)$/.test(base)) {
    const a = args;
    const known = /(nacos|powerjob|xxl-job|seaweed|kafka|zookeeper|elasticsearch|kibana|rocketmq|skywalking|sentinel|seata|nginx|tomcat|spring)/i.exec(a);
    if (known) return `${base} (${known[1].toLowerCase()})`;
    const jar = /-jar\s+(?:\S*\/)?([^\s/]+?)(?:-\d[\w.-]*)?\.jar/.exec(a);
    if (jar) return `${base} (${jar[1]})`;
    const main = /\s([a-zA-Z_][\w.]*\.)?([A-Z]\w+)(?:\s|$)/.exec(a.replace(/-\S+/g, ' '));
    if (main && base === 'java') return `${base} (${main[2]})`;
  }
  return base;
}

function parsePs(lines: string[]): Proc[] {
  const out: Proc[] = [];
  for (const l of lines) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(l);
    if (!m) continue;
    // Skip the monitoring commands themselves.
    if (/^(ps|head|awk|sort|uniq|sed|grep|sh|bash)$/.test(m[4]) && /@@SD@@|ps -eo|--sort/.test(m[5] + l)) continue;
    out.push({ pid: Number(m[1]), cpu: Number(m[2]), rssKb: Number(m[3]), name: procName(m[4], m[5]) });
  }
  return out.slice(0, 8);
}

function parseDf(lines: string[]): Map<string, Omit<Disk, 'inodePct'>> {
  const out = new Map<string, Omit<Disk, 'inodePct'>>();
  for (const l of lines.slice(1)) {
    const f = l.trim().split(/\s+/);
    if (f.length < 6) continue;
    const mount = f.slice(5).join(' ');
    const sizeKb = num(f[1]);
    if (!sizeKb || /^\/(proc|sys|dev|run)(\/|$)/.test(mount) || /^\/snap\//.test(mount)) continue;
    out.set(mount, { mount, dev: f[0], sizeKb, usedKb: num(f[2]), availKb: num(f[3]), pct: num(f[4].replace('%', '')) });
  }
  return out;
}

function parseListen(lines: string[]): Listen[] {
  const out: Listen[] = [];
  const seen = new Set<string>();
  for (const l of lines) {
    const f = l.trim().split(/\s+/);
    if (f.length < 4) continue;
    // ss -tlnpH: State Recv-Q Send-Q Local Peer Process ; netstat -tlnp: Proto Recv Send Local Foreign State PID/Program
    const isSs = /^LISTEN$/i.test(f[0]);
    const local = isSs ? f[3] : f[3];
    const m = /^(.*)[:.](\d+)$/.exec(local);
    if (!m) continue;
    const port = Number(m[2]);
    const procText = isSs ? f.slice(5).join(' ') : f[6] ?? '';
    const proc = isSs ? /"([^"]+)"/.exec(procText)?.[1] : procText.split('/')[1];
    const key = `${port}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ port, proto: isSs ? 'tcp' : f[0], addr: m[1].replace(/^\[|\]$/g, '') || '*', proc });
  }
  return out.sort((a, b) => a.port - b.port);
}

/** Virtual / container interfaces go after real ones (docker0, veth*, br-*, cni*, flannel*, …). */
const virtualIface = (n: string) => /^(lo|docker\d*|veth|br-|virbr|cni|flannel|cali|tunl|vxlan|kube|weave|tap|tun)/.test(n);

export function parseSample(out: string, prev: RawCounters | undefined, now = Date.now()): Sample | Unsupported {
  const s = sections(out);
  if (!s.has('end')) return { ok: false, reason: '监控命令没有执行完（可能被服务器截断）' };
  const kernelName = (s.get('uname') ?? [])[0]?.trim();
  if (kernelName && kernelName !== 'Linux') return { ok: false, reason: `这台是 ${kernelName}，监控目前只支持 Linux` };
  const stat = (s.get('stat') ?? [])[0] ?? '';
  if (!/^cpu\s/.test(stat)) return { ok: false, reason: '读不到 /proc（可能不是 Linux，或者是受限的 shell）' };

  // CPU: user nice system idle iowait irq softirq steal
  const f = stat.trim().split(/\s+/).slice(1).map(Number);
  const idle = (f[3] ?? 0) + (f[4] ?? 0);
  const total = f.slice(0, 8).reduce((a, b) => a + (b || 0), 0);
  let cpuPct: number | undefined;
  if (prev && total > prev.cpuTotal) cpuPct = Math.max(0, Math.min(100, (1 - (idle - prev.cpuIdle) / (total - prev.cpuTotal)) * 100));

  // Memory (kB). MemAvailable exists since kernel 3.14 (CentOS 7 backports it); fall back for older ones.
  const mi: Record<string, number> = {};
  for (const l of s.get('meminfo') ?? []) { const m = /^(\w+):\s+(\d+)/.exec(l); if (m) mi[m[1]] = Number(m[2]); }
  const totalKb = mi.MemTotal ?? 0;
  const availKb = mi.MemAvailable ?? (mi.MemFree ?? 0) + (mi.Buffers ?? 0) + (mi.Cached ?? 0);
  const swapTotalKb = mi.SwapTotal ?? 0;
  const swapUsedKb = Math.max(0, swapTotalKb - (mi.SwapFree ?? 0));

  // Network counters: "iface: rxBytes rxPkts … (8 rx fields) txBytes …"
  const netRaw: Record<string, { rx: number; tx: number }> = {};
  for (const l of s.get('netdev') ?? []) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(l);
    if (!m) continue;
    const v = m[2].trim().split(/\s+/).map(Number);
    netRaw[m[1]] = { rx: v[0] ?? 0, tx: v[8] ?? 0 };
  }
  const dt = prev ? (now - prev.at) / 1000 : 0;
  const net = Object.keys(netRaw)
    .filter((n) => n !== 'lo')
    .sort((a, b) => Number(virtualIface(a)) - Number(virtualIface(b)) || (netRaw[b].rx + netRaw[b].tx) - (netRaw[a].rx + netRaw[a].tx))
    .map((iface) => {
      const p = prev?.net[iface];
      // Counters can wrap or reset (interface restart): treat a decrease as "no data" rather than a huge spike.
      const ok = p && dt > 0 && netRaw[iface].rx >= p.rx && netRaw[iface].tx >= p.tx;
      return { iface, rxBps: ok ? (netRaw[iface].rx - p!.rx) / dt : undefined, txBps: ok ? (netRaw[iface].tx - p!.tx) / dt : undefined };
    });

  // Disks with inode usage.
  const df = parseDf(s.get('df') ?? []);
  const dfi = new Map<string, number>();
  for (const l of (s.get('dfi') ?? []).slice(1)) {
    const x = l.trim().split(/\s+/);
    if (x.length >= 6 && /\d+%/.test(x[4])) dfi.set(x.slice(5).join(' '), num(x[4].replace('%', '')));
  }
  const disks: Disk[] = [...df.values()].map((d) => ({ ...d, inodePct: dfi.get(d.mount) })).sort((a, b) => b.pct - a.pct);

  // TCP states.
  let estab = 0, timeWait = 0, tcpTotal = 0;
  for (const l of s.get('tcpstates') ?? []) {
    const m = /^\s*(\d+)\s+(\S+)/.exec(l);
    if (!m) continue;
    const n = Number(m[1]), st = m[2].toUpperCase();
    if (/^(STATE|PROTO|ACTIVE|STATE\b)/.test(st)) continue;
    tcpTotal += n;
    if (st === 'ESTAB' || st === 'ESTABLISHED') estab += n;
    if (st === 'TIME-WAIT' || st === 'TIME_WAIT') timeWait += n;
  }
  // Established connections per local port, for the listen table.
  const perPort = new Map<number, number>();
  for (const l of s.get('estab') ?? []) { const m = /^\s*(\d+)\s+(\d+)/.exec(l); if (m) perPort.set(Number(m[2]), Number(m[1])); }
  const listen = parseListen(s.get('listen') ?? []).map((x) => ({ ...x, conns: perPort.get(x.port) ?? 0 }));

  const [up] = ((s.get('uptime') ?? [])[0] ?? '0').trim().split(/\s+/);
  const la = ((s.get('loadavg') ?? [])[0] ?? '').trim().split(/\s+/).map(Number);
  const uname = s.get('uname') ?? [];
  return {
    ok: true,
    at: now,
    host: {
      name: (uname[2] ?? '').trim(),
      os: ((s.get('os') ?? [])[0] ?? '').trim() || 'Linux',
      kernel: (uname[1] ?? '').trim(),
      cores: Math.max(1, num((s.get('nproc') ?? [])[0])),
      uptimeSec: num(up),
    },
    load: [la[0] || 0, la[1] || 0, la[2] || 0],
    cpuPct,
    mem: { totalKb, availKb, usedPct: totalKb ? ((totalKb - availKb) / totalKb) * 100 : 0, swapTotalKb, swapUsedKb },
    net,
    disks,
    procsCpu: parsePs(s.get('ps') ?? []),
    procsMem: parsePs(s.get('psmem') ?? []),
    tcp: { total: tcpTotal, estab, timeWait },
    listen,
    raw: { at: now, cpuTotal: total, cpuIdle: idle, net: netRaw },
  };
}

export interface Thresholds { memPct: number; diskWarn: number; diskCrit: number; loadPerCore: number }
export const DEFAULT_THRESHOLDS: Thresholds = { memPct: 85, diskWarn: 85, diskCrit: 95, loadPerCore: 1 };

export type Level = 'ok' | 'warn' | 'crit';
/** Plain-language findings for the alert strip; every one carries a label (never colour alone). */
export function findings(s: Sample, t: Thresholds = DEFAULT_THRESHOLDS): { level: Level; text: string }[] {
  const out: { level: Level; text: string }[] = [];
  if (s.mem.usedPct >= t.memPct) out.push({ level: s.mem.usedPct >= 95 ? 'crit' : 'warn', text: `内存用了 ${Math.round(s.mem.usedPct)}%` });
  if (s.mem.swapUsedKb > 100 * 1024) out.push({ level: 'warn', text: `Swap 在用 ${Math.round(s.mem.swapUsedKb / 1024)} MB，内存可能不够` });
  if (s.load[0] > s.host.cores * t.loadPerCore) out.push({ level: s.load[0] > s.host.cores * 2 ? 'crit' : 'warn', text: `负载 ${s.load[0].toFixed(2)} 超过核数 ${s.host.cores}` });
  for (const d of s.disks) {
    if (d.pct >= t.diskCrit) out.push({ level: 'crit', text: `${d.mount} 磁盘 ${d.pct}%，快满了` });
    else if (d.pct >= t.diskWarn) out.push({ level: 'warn', text: `${d.mount} 磁盘 ${d.pct}%` });
    if ((d.inodePct ?? 0) >= t.diskWarn) out.push({ level: (d.inodePct ?? 0) >= t.diskCrit ? 'crit' : 'warn', text: `${d.mount} inode 用了 ${d.inodePct}%（文件太多）` });
  }
  return out;
}
