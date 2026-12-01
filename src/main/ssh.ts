import net from 'node:net';
import { createHash } from 'node:crypto';
import { Client, ConnectConfig } from 'ssh2';
import type { Duplex } from 'node:stream';
import { Connection } from './types';
import { Store } from './store';

const READY_TIMEOUT = 15000;

export class StepError extends Error {
  constructor(readonly step: string, message: string) {
    super(`${step}：${message}`);
  }
}

/** Turn low-level errors into something a field engineer can act on. */
export function explain(err: any): string {
  const code = err?.code ?? err?.level;
  const msg = String(err?.message ?? err);
  if (code === 'ECONNREFUSED') return '端口拒绝连接（服务未启动或端口错误）';
  if (code === 'ETIMEDOUT' || /timed out/i.test(msg)) return '连接超时（网络不通、防火墙或地址错误）';
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '无法解析主机名';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return '主机不可达';
  if (code === 'ECONNRESET') return '连接被对端重置';
  if (code === 'client-authentication' || /authentication/i.test(msg)) return '认证失败（用户名、密码或私钥不正确）';
  if (/passphrase/i.test(msg)) return '私钥口令错误或私钥格式不支持';
  if (/self.signed|unable to verify|certificate/i.test(msg)) return `证书校验失败：${msg}`;
  if (/hostname|altnames/i.test(msg)) return `证书主机名不匹配：${msg}`;
  return msg;
}

export function sshAuth(store: Store, c: Connection): Partial<ConnectConfig> {
  if (c.authMethod === 'key') {
    if (!c.keyId) throw new StepError(c.name, '未选择私钥');
    const key = store.getSecret('certs', c.keyId);
    if (!key) throw new StepError(c.name, '私钥不存在，请在证书中心重新导入');
    return { privateKey: key, passphrase: store.getSecret('passphrases', c.keyId) };
  }
  return { password: store.getSecret('passwords', c.id) ?? '' };
}

/** SHA256 fingerprint of an SSH public key blob, in OpenSSH's form (base64 without padding). */
export function keyFingerprint(key: Buffer): string {
  return createHash('sha256').update(key).digest('base64').replace(/=+$/, '');
}
/** Key type from the blob header, e.g. "ssh-ed25519". */
export function keyAlgorithm(key: Buffer): string {
  if (key.length < 4) return 'unknown';
  const n = key.readUInt32BE(0);
  return n > 0 && n < 64 && key.length >= 4 + n ? key.subarray(4, 4 + n).toString('latin1') : 'unknown';
}

export class HostKeyChanged extends Error {
  constructor(readonly hostPort: string, readonly expected: string, readonly got: string) {
    super(`主机密钥和上次不一样，已拒绝连接（可能有人冒充服务器，也可能服务器重装过）。` +
      `\n上次：SHA256:${expected}\n这次：SHA256:${got}` +
      `\n先向服务器管理员核对指纹；确认是服务器重装后，在连接编辑里点「重置主机指纹」再连。`);
  }
}

/**
 * Trust on first use, like OpenSSH known_hosts: the first key for host:port is recorded; a different
 * key later is refused. Keyed by the address actually dialled (jump hops by their own host:port).
 */
export function hostVerifierFor(store: Store, host: string, port: number, onReject: (e: HostKeyChanged) => void) {
  const id = `${host.toLowerCase()}:${port}`;
  return (key: Buffer): boolean => {
    const fp = keyFingerprint(key);
    const known = (store.data.knownHosts ??= {});
    const cur = known[id];
    if (!cur) {
      known[id] = { fp, alg: keyAlgorithm(key), at: Date.now() };
      store.save();
      return true;
    }
    if (cur.fp === fp) return true;
    onReject(new HostKeyChanged(id, cur.fp, fp));
    return false;
  };
}

/** Forget a recorded host key (after the user confirmed the server was reinstalled). */
export function forgetHostKey(store: Store, host: string, port: number): boolean {
  const id = `${host.toLowerCase()}:${port}`;
  if (!store.data.knownHosts?.[id]) return false;
  delete store.data.knownHosts[id];
  store.save();
  return true;
}

function connectClient(cfg: ConnectConfig, label: string, hk?: { store: Store; host: string; port: number }): Promise<Client> {
  return new Promise((resolve, reject) => {
    const cl = new Client();
    let changed: HostKeyChanged | undefined;
    const fail = (e: any) => {
      cl.end();
      reject(changed ? new StepError(label, changed.message) : new StepError(label, explain(e)));
    };
    if (hk) cfg = { ...cfg, hostVerifier: hostVerifierFor(hk.store, hk.host, hk.port, (e) => (changed = e)) };
    cl.once('ready', () => {
      cl.removeListener('error', fail);
      resolve(cl);
    });
    cl.once('error', fail);
    cl.connect({ readyTimeout: READY_TIMEOUT, keepaliveInterval: 15000, keepaliveCountMax: 4, ...cfg });
  });
}

function forwardOut(cl: Client, host: string, port: number, label: string): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    cl.forwardOut('127.0.0.1', 0, host, port, (err, stream) =>
      err ? reject(new StepError(label, `转发到 ${host}:${port} 失败：${explain(err)}`)) : resolve(stream),
    );
  });
}

/** A chain of SSH clients; closing it closes every hop. */
export class SshChain {
  constructor(readonly clients: Client[]) {}
  get last(): Client | undefined {
    return this.clients[this.clients.length - 1];
  }
  close() {
    for (const c of [...this.clients].reverse()) c.end();
  }
}

/**
 * Connect through `hops` in order. Each hop after the first is reached by
 * forwarding a channel over the previous one, so only the first hop needs to
 * be reachable from this machine.
 */
export async function connectChain(store: Store, hops: Connection[]): Promise<SshChain> {
  const clients: Client[] = [];
  try {
    for (const hop of hops) {
      const prev = clients[clients.length - 1];
      const sock = prev ? await forwardOut(prev, hop.host, hop.port, `跳板 ${hop.name}`) : undefined;
      clients.push(
        await connectClient(
          { host: hop.host, port: hop.port, username: hop.username, sock, ...sshAuth(store, hop) },
          `SSH ${hop.name}`,
          { store, host: hop.host, port: hop.port },
        ),
      );
    }
    return new SshChain(clients);
  } catch (e) {
    for (const c of clients.reverse()) c.end();
    throw e;
  }
}

export function resolveJumps(store: Store, c: Connection): Connection[] {
  const seen = new Set<string>([c.id]);
  return c.jumpChain.map((id) => {
    if (seen.has(id)) throw new StepError(c.name, '跳板链存在循环引用');
    seen.add(id);
    const j = store.data.connections.find((x) => x.id === id);
    if (!j) throw new StepError(c.name, '跳板连接已被删除');
    if (j.type !== 'ssh') throw new StepError(c.name, `跳板 ${j.name} 不是 SSH 连接`);
    return j;
  });
}

/**
 * A local TCP listener on 127.0.0.1:<random> that forwards every accepted socket
 * through the SSH chain to target host:port. Drivers that only speak TCP
 * (mysql2, pg, ioredis) connect to the local port as if it were the server.
 */
export class Tunnel {
  private server?: net.Server;
  private extra: Tunnel[] = [];
  localPort = 0;

  constructor(private chain: SshChain, private label: string) {}

  async open(host: string, port: number): Promise<number> {
    const last = this.chain.last;
    if (!last) throw new Error('隧道没有 SSH 跳板');
    this.server = net.createServer((sock) => {
      last.forwardOut('127.0.0.1', sock.remotePort ?? 0, host, port, (err, stream) => {
        if (err) return sock.destroy(err);
        sock.pipe(stream).pipe(sock);
        sock.on('error', () => stream.destroy());
        stream.on('error', () => sock.destroy());
        sock.on('close', () => stream.destroy());
      });
    });
    await new Promise<void>((resolve, reject) => {
      this.server!.once('error', reject);
      this.server!.listen(0, '127.0.0.1', () => resolve());
    });
    this.localPort = (this.server.address() as net.AddressInfo).port;
    // Probe once so "target unreachable from the jump host" fails here, not later.
    await forwardOut(last, host, port, this.label).then((s) => s.destroy());
    return this.localPort;
  }

  private ports = new Map<string, Promise<number>>();
  /**
   * Local port for any host:port behind the chain, opened on first use.
   * Kafka brokers advertise their own addresses after bootstrap, so the set of
   * targets is only known at runtime.
   */
  portFor(host: string, port: number): Promise<number> {
    const k = `${host}:${port}`;
    let p = this.ports.get(k);
    if (!p) {
      const sub = new Tunnel(this.chain, `${this.label} → ${k}`);
      this.extra.push(sub);
      p = sub.open(host, port);
      p.catch(() => this.ports.delete(k));
      this.ports.set(k, p);
    }
    return p;
  }

  /** Extra listeners for cluster nodes, all sharing the same chain. */
  async openMany(targets: { host: string; port: number }[]): Promise<Map<string, number>> {
    const map = new Map<string, number>();
    for (const t of targets) {
      const sub = new Tunnel(this.chain, this.label);
      const p = await sub.open(t.host, t.port);
      this.extra.push(sub);
      map.set(`${t.host}:${t.port}`, p);
    }
    return map;
  }
  close() {
    this.server?.close();
    for (const t of this.extra) t.close();
    this.chain.close();
  }
}

/** Host/port to dial: either directly, or a local tunnel port. */
export interface Endpoint {
  host: string;
  port: number;
  tunnel?: Tunnel;
  hops: string[];
}

export async function endpointFor(store: Store, c: Connection): Promise<Endpoint> {
  const jumps = resolveJumps(store, c);
  if (!jumps.length) return { host: c.host, port: c.port, hops: [] };
  const chain = await connectChain(store, jumps);
  const t = new Tunnel(chain, `从 ${jumps[jumps.length - 1].name} 访问 ${c.host}:${c.port}`);
  try {
    const port = await t.open(c.host, c.port);
    return { host: '127.0.0.1', port, tunnel: t, hops: jumps.map((j) => j.name) };
  } catch (e) {
    t.close();
    throw e;
  }
}
