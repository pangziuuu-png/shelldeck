/**
 * 网络探测 (design/v27-net.html) — pure parsing / validation / command building.
 * No I/O here: net.ts runs things locally, api.ts runs the remote scripts over SSH.
 *
 * Everything the user types is validated here first (validHost / parsePorts) and only
 * ever reaches a remote command as a plain host name or a decimal port number, so the
 * fixed script templates below cannot be turned into something else.
 */

// ---------------------------------------------------------------- input validation
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

export function isIpv4(s: string): boolean {
  const m = IPV4.exec(s.trim());
  return !!m && m.slice(1).every((p) => p.length <= 3 && Number(p) <= 255 && (p === '0' || !p.startsWith('0')));
}

/** A target we are willing to put into a command: IPv4 or a DNS name. No spaces, quotes, shell characters. */
export function validHost(s: string): boolean {
  const t = s.trim();
  if (!t || t.length > 253) return false;
  if (isIpv4(t)) return true;
  if (/^\d+(\.\d+)*$/.test(t)) return false; // a malformed number, not a name
  return t.split('.').every((l) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(l));
}

/** `host`, `host:port`, `host:p1,p2` → the host part only. */
export function hostOf(s: string): string {
  const t = s.trim();
  const i = t.lastIndexOf(':');
  return i > 0 && !t.slice(i + 1).includes('.') ? t.slice(0, i) : t;
}

export function checkHost(s: string): string | null {
  const t = s.trim();
  if (!t) return '请填目标 IP 或域名';
  if (/[\s"'`$;&|<>()\\]/.test(t)) return '目标里有不允许的字符，只能填 IP 或域名';
  if (!validHost(t)) return `"${t}" 不是合法的 IP 或域名`;
  return null;
}

export const MAX_PORTS = 64;

/**
 * "22, 3306 6379" / "8000-8010" / "172.16.28.131:3306" → a de-duplicated port list.
 * A range is expanded; the total is capped so one probe can't fan out to a scan.
 */
export function parsePorts(s: string): { ok: true; ports: number[] } | { ok: false; error: string } {
  const txt = s.trim();
  if (!txt) return { ok: false, error: '请填端口，多个用逗号或空格分开' };
  const out: number[] = [];
  for (const piece of txt.split(/[\s,;，、]+/).filter(Boolean)) {
    const tail = piece.includes(':') ? piece.slice(piece.lastIndexOf(':') + 1) : piece;
    const range = /^(\d{1,5})\s*[-~]\s*(\d{1,5})$/.exec(tail);
    if (range) {
      const a = Number(range[1]), b = Number(range[2]);
      if (!okPort(a) || !okPort(b)) return { ok: false, error: `端口要在 1 – 65535 之间：${tail}` };
      if (b < a) return { ok: false, error: `端口范围写反了：${tail}` };
      if (b - a + 1 > MAX_PORTS) return { ok: false, error: `一次最多 ${MAX_PORTS} 个端口，${tail} 太多了` };
      for (let p = a; p <= b; p++) if (!out.includes(p)) out.push(p);
      continue;
    }
    if (!/^\d{1,5}$/.test(tail) || !okPort(Number(tail))) return { ok: false, error: `端口不对：${piece}` };
    const p = Number(tail);
    if (!out.includes(p)) out.push(p);
  }
  if (!out.length) return { ok: false, error: '没认出端口' };
  if (out.length > MAX_PORTS) return { ok: false, error: `一次最多 ${MAX_PORTS} 个端口，现在是 ${out.length} 个` };
  return { ok: true, ports: out };
}
const okPort = (n: number) => Number.isInteger(n) && n >= 1 && n <= 65535;

// ---------------------------------------------------------------- well-known ports
const PORT_NAMES: Record<number, string> = {
  21: 'FTP', 22: 'SSH', 23: 'Telnet', 25: 'SMTP', 53: 'DNS', 80: 'HTTP', 110: 'POP3', 123: 'NTP',
  135: 'RPC', 139: 'NetBIOS', 143: 'IMAP', 161: 'SNMP', 389: 'LDAP', 443: 'HTTPS', 445: 'SMB 共享',
  587: 'SMTP', 873: 'rsync', 1080: 'SOCKS 代理', 1433: 'SQL Server', 1521: 'Oracle', 1883: 'MQTT',
  2049: 'NFS', 2181: 'ZooKeeper', 2375: 'Docker（不加密）', 2376: 'Docker TLS', 2379: 'etcd',
  3000: 'Grafana / Node', 3306: 'MySQL', 3389: '远程桌面', 5432: 'PostgreSQL', 5601: 'Kibana',
  5672: 'RabbitMQ', 6379: 'Redis', 7001: 'WebLogic', 8000: 'HTTP（常用）', 8080: 'Tomcat / HTTP',
  8081: 'Nexus', 8086: 'InfluxDB', 8161: 'ActiveMQ 管理台', 8443: 'HTTPS（备用）', 8500: 'Consul',
  8848: 'Nacos', 8849: 'Nacos', 9000: 'MinIO / SonarQube', 9090: 'Prometheus', 9092: 'Kafka',
  9200: 'Elasticsearch', 9300: 'ES 集群通信', 9876: 'RocketMQ NameServer', 10909: 'RocketMQ Broker',
  10911: 'RocketMQ Broker', 11211: 'Memcached', 15672: 'RabbitMQ 管理台', 27017: 'MongoDB', 50070: 'HDFS',
};
export const portName = (p: number): string => PORT_NAMES[p] ?? '';

// ---------------------------------------------------------------- ping output
export type PingFail = 'timeout' | 'unreachable' | 'dns' | 'other';
export type PingOne =
  | { ok: true; ms: number; under?: boolean; ttl?: number; from?: string }
  | { ok: false; reason: PingFail; text: string };

/**
 * One ping round, from either Windows `ping -n 1` or Linux `ping -c 1`,
 * in Chinese or English. Only the reply line carries a time; everything else is a failure.
 */
export function parsePing(out: string): PingOne {
  const txt = out.replace(/\r/g, '');
  const low = txt.toLowerCase();
  const dns = /unknown host|name or service not known|找不到主机|无法解析|could not find host|name does not resolve/i.test(txt);
  if (dns) return { ok: false, reason: 'dns', text: '域名解析不了' };
  // "time=1.23 ms" / "时间<1ms" — the summary lines ("最短 = 0ms", "min/avg/max") don't match.
  const t = /(?:time|时间)\s*([=<])\s*([\d.]+)\s*ms/i.exec(txt);
  if (t) {
    const ttl = /(?:ttl|TTL)\s*=\s*(\d+)/i.exec(txt);
    const from = /(?:bytes from|来自)\s*([0-9a-zA-Z.:_-]+)/i.exec(txt);
    return {
      ok: true,
      ms: Number(t[2]),
      ...(t[1] === '<' ? { under: true } : {}),
      ...(ttl ? { ttl: Number(ttl[1]) } : {}),
      ...(from ? { from: from[1].replace(/[:.]$/, '') } : {}),
    };
  }
  if (/unreachable|无法访问|网络不可达|不可达/i.test(txt)) return { ok: false, reason: 'unreachable', text: '目标不可达（路由不通）' };
  if (/request timed out|请求超时|100% (?:packet )?loss|丢失 = 1 \(100% 丢失\)|超时/i.test(low) || /100%/.test(txt)) {
    return { ok: false, reason: 'timeout', text: '超时没回应' };
  }
  const first = txt.split('\n').map((l) => l.trim()).find((l) => l && !/^ping/i.test(l));
  return { ok: false, reason: 'other', text: first ? first.slice(0, 120) : '没有回应' };
}

export interface PingStats {
  sent: number; recv: number; lossPct: number;
  min?: number; avg?: number; max?: number; jitter?: number;
}
/** Stats over the rounds collected so far. `null` entries are lost packets. */
export function pingStats(samples: (number | null)[]): PingStats {
  const got = samples.filter((x): x is number => x !== null);
  const sent = samples.length;
  const st: PingStats = { sent, recv: got.length, lossPct: sent ? Math.round(((sent - got.length) / sent) * 1000) / 10 : 0 };
  if (!got.length) return st;
  st.min = Math.min(...got);
  st.max = Math.max(...got);
  st.avg = Math.round((got.reduce((a, b) => a + b, 0) / got.length) * 10) / 10;
  // Mean deviation between consecutive replies — what you feel as an unstable link.
  if (got.length > 1) {
    let d = 0;
    for (let i = 1; i < got.length; i++) d += Math.abs(got[i] - got[i - 1]);
    st.jitter = Math.round((d / (got.length - 1)) * 10) / 10;
  }
  return st;
}

// ---------------------------------------------------------------- port results
export type PortState = 'open' | 'refused' | 'timeout' | 'unreachable' | 'error';
export interface PortRow { host: string; port: number; state: PortState; ms?: number; name: string; note: string }

const NOTES: Record<PortState, string> = {
  open: '',
  refused: '端口没开或服务没启动（网络是通的）',
  timeout: '没有任何回应，多半被防火墙 / 安全组拦了',
  unreachable: '网络不通，路由或网段有问题',
  error: '探测没执行成功',
};
export function portRow(host: string, port: number, state: PortState, ms?: number, extra?: string): PortRow {
  const name = portName(port);
  return { host, port, state, ...(ms === undefined ? {} : { ms }), name, note: extra ?? NOTES[state] };
}
export const stateLabel = (s: PortState): string =>
  s === 'open' ? '通' : s === 'refused' ? '拒绝' : s === 'timeout' ? '超时' : s === 'unreachable' ? '不可达' : '出错';

// ---------------------------------------------------------------- remote scripts
const M = '@@SD@@';

/**
 * Remote port probe. Fixed script; `host` and `ports` are already validated.
 * Prefers bash's built-in /dev/tcp because `timeout` then tells refused (fast non-zero)
 * from filtered (exit 124) apart; falls back to nc, and says so in the mode line.
 */
export function remotePortScript(host: string, ports: number[], timeoutSec = 3): string {
  const list = ports.join(' ');
  const t = Math.max(1, Math.min(30, Math.round(timeoutSec)));
  return [
    `LC_ALL=C; export LC_ALL`,
    // Can this bash do /dev/tcp? A closed local port answers "Connection refused" when it can.
    `MODE=none`,
    `if (exec 3<>/dev/tcp/127.0.0.1/1) 2>/dev/null; then MODE=devtcp; else`,
    `  case "$( (exec 3<>/dev/tcp/127.0.0.1/1) 2>&1 )" in *efused*|*imed*out*) MODE=devtcp;; esac`,
    `fi`,
    `HAVE_TIMEOUT=0; command -v timeout >/dev/null 2>&1 && HAVE_TIMEOUT=1`,
    `HAVE_NC=0; command -v nc >/dev/null 2>&1 && HAVE_NC=1`,
    `if [ "$MODE" = none ] && [ "$HAVE_NC" = 1 ]; then MODE=nc; fi`,
    `if [ "$MODE" = devtcp ] && [ "$HAVE_TIMEOUT" = 0 ] && [ "$HAVE_NC" = 1 ]; then MODE=nc; fi`,
    `echo ${M}mode $MODE $HAVE_TIMEOUT`,
    `for p in ${list}; do`,
    `  s=$(date +%s%3N 2>/dev/null || echo 0)`,
    `  if [ "$MODE" = devtcp ]; then`,
    `    if [ "$HAVE_TIMEOUT" = 1 ]; then timeout ${t} bash -c "exec 3<>/dev/tcp/${host}/$p" >/dev/null 2>&1; r=$?;`,
    `    else (exec 3<>/dev/tcp/${host}/$p) >/dev/null 2>&1; r=$?; fi`,
    `  elif [ "$MODE" = nc ]; then nc -z -w ${t} ${host} $p >/dev/null 2>&1; r=$?`,
    `  else r=255; fi`,
    `  e=$(date +%s%3N 2>/dev/null || echo 0)`,
    `  echo ${M}p $p $r $s $e`,
    `done`,
    `echo ${M}end`,
  ].join('\n');
}

/** Parse remotePortScript output. `timeoutSec` must match what was asked for. */
export function parseRemotePorts(out: string, host: string, ports: number[], timeoutSec = 3): { rows: PortRow[]; mode: string; note?: string } {
  const lines = out.replace(/\r/g, '').split('\n');
  let mode = 'none', haveTimeout = true;
  const seen = new Map<number, { r: number; ms?: number }>();
  for (const l of lines) {
    if (!l.startsWith(M)) continue;
    const f = l.slice(M.length).trim().split(/\s+/);
    if (f[0] === 'mode') { mode = f[1] ?? 'none'; haveTimeout = f[2] === '1'; continue; }
    if (f[0] === 'p') {
      const p = Number(f[1]), r = Number(f[2]), s = Number(f[3]), e = Number(f[4]);
      const ms = s > 0 && e >= s ? e - s : undefined;
      seen.set(p, { r, ...(ms === undefined ? {} : { ms }) });
    }
  }
  const limit = timeoutSec * 1000;
  const rows = ports.map((p) => {
    const g = seen.get(p);
    if (!g) return portRow(host, p, 'error', undefined, '服务器没有返回这个端口的结果');
    if (g.r === 0) return portRow(host, p, 'open', g.ms);
    // `timeout` kills the child with 124 (or 137 when it needs SIGKILL).
    if (g.r === 124 || g.r === 137) return portRow(host, p, 'timeout', g.ms);
    if (mode === 'nc') {
      // nc -z gives 1 for both refused and filtered: fall back to how long it took.
      if (g.ms !== undefined && g.ms >= limit - 200) return portRow(host, p, 'timeout', g.ms, '没有回应，多半被防火墙拦了（服务器上用的是 nc，拒绝和超时靠耗时区分）');
      return portRow(host, p, 'refused', g.ms);
    }
    if (!haveTimeout && g.ms !== undefined && g.ms >= 2000) return portRow(host, p, 'timeout', g.ms, '没有回应，多半被防火墙拦了（服务器上没有 timeout 命令，按耗时判断）');
    if (g.r === 255) return portRow(host, p, 'error', undefined, '服务器上既没有 bash 的 /dev/tcp 也没有 nc，没法探测端口');
    return portRow(host, p, 'refused', g.ms);
  });
  const note = mode === 'none'
    ? '服务器上既没有 bash /dev/tcp 也没装 nc，端口探测用不了'
    : mode === 'nc'
      ? '服务器上用 nc 探测：拒绝和超时只能按耗时区分，不如 /dev/tcp 准'
      : !haveTimeout ? '服务器上没有 timeout 命令，超时判断按耗时估算' : undefined;
  return { rows, mode, ...(note ? { note } : {}) };
}

/** Remote ping: one round, so the UI can keep its own running stats and stop any time. */
export function remotePingScript(host: string, timeoutSec = 2): string {
  const t = Math.max(1, Math.min(10, Math.round(timeoutSec)));
  return `LC_ALL=C; export LC_ALL; ping -n -c 1 -W ${t} ${host} 2>&1 || true`;
}

/** Remote listening ports. Read-only; -p needs root, so fall back without it. */
export function remoteListenScript(): string {
  return [
    `LC_ALL=C; export LC_ALL`,
    `echo ${M}listen`,
    `(ss -ltnpH 2>/dev/null || ss -ltnH 2>/dev/null || netstat -ltnp 2>/dev/null || netstat -ltn 2>/dev/null) | cat`,
    `echo ${M}end`,
  ].join('\n');
}

export interface ListenRow { proto: string; addr: string; port: number; proc: string; name: string }

/** Parse `ss -ltn` / `netstat -ltn` listen lines (either tool, with or without the process column). */
export function parseListen(out: string): ListenRow[] {
  const rows: ListenRow[] = [];
  for (const raw of out.replace(/\r/g, '').split('\n')) {
    const l = raw.trim();
    if (!l || l.startsWith(M) || /^(Netid|Proto|Active|State)/i.test(l)) continue;
    const f = l.split(/\s+/);
    // ss:      LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=1,fd=3))
    // netstat: tcp 0 0 0.0.0.0:22 0.0.0.0:* LISTEN 1/sshd
    const local = f.find((x, i) => i > 0 && /[:.]\d+$/.test(x) && !/[:.]\*$/.test(x));
    if (!local) continue;
    const cut = local.lastIndexOf(':') > 0 ? local.lastIndexOf(':') : local.lastIndexOf('.');
    const port = Number(local.slice(cut + 1));
    if (!okPort(port)) continue;
    let addr = local.slice(0, cut) || '*';
    if (addr === '0.0.0.0' || addr === '*' || addr === '::' || addr === '[::]') addr = '所有网卡';
    else if (addr === '127.0.0.1' || addr === '[::1]') addr = '只本机';
    const users = /users:\(\("([^"]+)"/.exec(l);
    const nst = /\s(\d+)\/(\S+)\s*$/.exec(l);
    const proc = users ? users[1] : nst ? nst[2] : '';
    const proto = /^(tcp6?|udp6?)\b/i.exec(l)?.[1]?.toLowerCase() ?? 'tcp';
    if (rows.some((r) => r.port === port && r.addr === addr)) continue;
    rows.push({ proto, addr, port, proc, name: portName(port) });
  }
  return rows.sort((a, b) => a.port - b.port);
}

/** Remote DNS resolve: getent is everywhere; nslookup/dig when it isn't. */
export function remoteDnsScript(host: string): string {
  return [
    `LC_ALL=C; export LC_ALL`,
    `echo ${M}dns`,
    `getent ahosts ${host} 2>/dev/null || nslookup ${host} 2>/dev/null || dig +short ${host} 2>/dev/null || echo FAILED`,
    `echo ${M}resolv`,
    `grep -E '^nameserver' /etc/resolv.conf 2>/dev/null | awk '{print $2}'`,
    `echo ${M}end`,
  ].join('\n');
}

export interface DnsResult { ok: boolean; host: string; addrs: string[]; servers: string[]; error?: string }

export function parseRemoteDns(out: string, host: string): DnsResult {
  const txt = out.replace(/\r/g, '');
  const parts = txt.split(M);
  const body = parts.find((p) => p.startsWith('dns')) ?? '';
  const res = parts.find((p) => p.startsWith('resolv')) ?? '';
  const addrs: string[] = [];
  for (const l of body.split('\n').slice(1)) {
    for (const m of l.matchAll(/\b(\d{1,3}(?:\.\d{1,3}){3})\b/g)) {
      // nslookup echoes the resolver's own address in a "Server:" line.
      if (/^(Server|Address):\s*\d/.test(l.trim()) && /Server/.test(l)) continue;
      if (isIpv4(m[1]) && !addrs.includes(m[1])) addrs.push(m[1]);
    }
    for (const m of l.matchAll(/\b([0-9a-f]{0,4}:[0-9a-f:]{2,})\b/gi)) if (!addrs.includes(m[1])) addrs.push(m[1]);
  }
  const servers = res.split('\n').slice(1).map((s) => s.trim()).filter((s) => isIpv4(s));
  if (/FAILED/.test(body) || !addrs.length) return { ok: false, host, addrs: [], servers, error: '解析不出来：域名不存在，或者这台服务器的 DNS 不通' };
  return { ok: true, host, addrs, servers };
}

/** Windows `netstat -ano` listen lines (local machine). */
export function parseNetstatWin(out: string): ListenRow[] {
  const rows: ListenRow[] = [];
  for (const raw of out.replace(/\r/g, '').split('\n')) {
    const f = raw.trim().split(/\s+/);
    if (f.length < 4 || !/^TCP$/i.test(f[0]) || !/LISTEN/i.test(f[3])) continue;
    const cut = f[1].lastIndexOf(':');
    const port = Number(f[1].slice(cut + 1));
    if (!okPort(port)) continue;
    let addr = f[1].slice(0, cut) || '*';
    if (addr === '0.0.0.0' || addr === '[::]') addr = '所有网卡';
    else if (addr === '127.0.0.1' || addr === '[::1]') addr = '只本机';
    if (rows.some((r) => r.port === port && r.addr === addr)) continue;
    rows.push({ proto: 'tcp', addr, port, proc: f[4] ? `pid ${f[4]}` : '', name: portName(port) });
  }
  return rows.sort((a, b) => a.port - b.port);
}
