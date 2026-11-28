/**
 * Local network probing from this PC (design/v27-net.html, 图 1/图 2 "我这台电脑").
 *
 * ping shells out to the system ping (sending raw ICMP from Node needs admin rights);
 * ports use a plain TCP connect, which is what telnet does; DNS uses the system resolver.
 * Every host/port is validated by netprobe.ts before it gets here, and ping is spawned
 * with an argument array — never a shell string.
 */
import { execFile } from 'node:child_process';
import net from 'node:net';
import dns from 'node:dns';
import {
  checkHost, parsePing, portRow, parseNetstatWin, parseListen,
  type PingOne, type PortRow, type ListenRow,
} from './netprobe';

const WIN = process.platform === 'win32';

/** One ping round. Resolves to a failure object rather than throwing, so a loop can keep going. */
export function pingOnce(host: string, timeoutMs = 2000): Promise<PingOne> {
  const bad = checkHost(host);
  if (bad) return Promise.resolve({ ok: false as const, reason: 'other' as const, text: bad });
  const h = host.trim();
  const args = WIN
    ? ['-n', '1', '-w', String(Math.max(200, Math.min(10_000, timeoutMs))), h]
    : ['-n', '-c', '1', '-W', String(Math.max(1, Math.round(timeoutMs / 1000))), h];
  return new Promise((resolve) => {
    execFile(WIN ? 'ping' : 'ping', args, { timeout: timeoutMs + 3000, windowsHide: true, maxBuffer: 256 * 1024, encoding: 'buffer' }, (err, stdout, stderr) => {
      const out = decode(Buffer.concat([stdout as Buffer, stderr as Buffer]));
      if (!out.trim()) {
        resolve({ ok: false, reason: 'other', text: err ? `执行 ping 失败：${err.message}` : '没有输出' });
        return;
      }
      resolve(parsePing(out));
    });
  });
}

/**
 * Windows ping prints in the console codepage (GBK on Chinese systems), so the
 * Chinese words parsePing looks for would otherwise be mojibake.
 */
function decode(b: Buffer): string {
  const utf8 = b.toString('utf8');
  if (!utf8.includes('�')) return utf8;
  try { return new TextDecoder('gbk').decode(b); } catch { return utf8; }
}

/** TCP connect test: open / refused / timeout / unreachable, with the handshake time. */
export function probePort(host: string, port: number, timeoutMs = 3000): Promise<PortRow> {
  const h = host.trim();
  return new Promise((resolve) => {
    const started = Date.now();
    const s = new net.Socket();
    let done = false;
    const end = (row: PortRow) => {
      if (done) return;
      done = true;
      s.destroy();
      resolve(row);
    };
    s.setTimeout(timeoutMs);
    s.once('connect', () => end(portRow(h, port, 'open', Date.now() - started)));
    s.once('timeout', () => end(portRow(h, port, 'timeout', Date.now() - started)));
    s.once('error', (e: NodeJS.ErrnoException) => {
      const c = e.code ?? '';
      if (c === 'ECONNREFUSED' || c === 'ECONNRESET') return end(portRow(h, port, 'refused', Date.now() - started));
      if (c === 'EHOSTUNREACH' || c === 'ENETUNREACH') return end(portRow(h, port, 'unreachable', Date.now() - started));
      if (c === 'ETIMEDOUT') return end(portRow(h, port, 'timeout', Date.now() - started));
      if (c === 'ENOTFOUND' || c === 'EAI_AGAIN') return end(portRow(h, port, 'error', undefined, '域名解析不了'));
      end(portRow(h, port, 'error', undefined, e.message));
    });
    s.connect(port, h);
  });
}

/** Probe a list of ports with limited concurrency, in the order the user typed them. */
export async function probePorts(host: string, ports: number[], timeoutMs = 3000, limit = 8): Promise<PortRow[]> {
  const out: PortRow[] = new Array(ports.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= ports.length) return;
      out[i] = await probePort(host, ports[i], timeoutMs);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, ports.length) }, worker));
  return out;
}

export interface LocalDns {
  ok: boolean;
  host: string;
  addrs: { address: string; family: number }[];
  servers: string[];
  reverse?: string[];
  ms: number;
  error?: string;
}

/** Resolve a name with the system resolver (same answer the app itself would get). */
export async function resolveHost(host: string): Promise<LocalDns> {
  const h = host.trim();
  const servers = (() => { try { return dns.getServers(); } catch { return []; } })();
  const t0 = Date.now();
  try {
    const addrs = await dns.promises.lookup(h, { all: true, verbatim: true });
    const ms = Date.now() - t0;
    let reverse: string[] | undefined;
    if (addrs[0]) { try { reverse = await dns.promises.reverse(addrs[0].address); } catch { /* no PTR record */ } }
    return { ok: true, host: h, addrs, servers, ...(reverse?.length ? { reverse } : {}), ms };
  } catch (e: any) {
    const code = e?.code ?? '';
    const error = code === 'ENOTFOUND' ? '这个域名解析不出来（不存在，或者本机 DNS 不通）'
      : code === 'EAI_AGAIN' ? 'DNS 服务器没响应（网络或 DNS 配置有问题）'
        : e?.message ?? String(e);
    return { ok: false, host: h, addrs: [], servers, ms: Date.now() - t0, error };
  }
}

/** Ports this PC is listening on. */
export function localListen(): Promise<ListenRow[]> {
  return new Promise((resolve) => {
    const cmd = WIN ? { file: 'netstat', args: ['-ano', '-p', 'TCP'] } : { file: 'sh', args: ['-c', 'ss -ltnp 2>/dev/null || netstat -ltnp 2>/dev/null || netstat -ltn'] };
    execFile(cmd.file, cmd.args, { timeout: 10_000, windowsHide: true, maxBuffer: 4 * 1024 * 1024, encoding: 'buffer' }, (_err, stdout) => {
      const out = decode(stdout as Buffer);
      resolve(WIN ? parseNetstatWin(out) : parseListen(out));
    });
  });
}
