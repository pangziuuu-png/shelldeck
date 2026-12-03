import net from 'node:net';
import tls from 'node:tls';
import zookeeper from 'node-zookeeper-client';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';

export interface ZkStat {
  version: number; cversion: number; aversion: number; numChildren: number; dataLength: number;
  ctime: number; mtime: number; czxid: string; mzxid: string; ephemeralOwner: string; ephemeral: boolean;
}
export interface ZkChild { name: string; path: string; numChildren: number; ephemeral: boolean; dataLength: number }
export interface ZkAcl { perms: string; scheme: string; id: string }
export interface ZkServer { addr: string; ok: boolean; mode?: string; connections?: number; avgLatency?: number; outstanding?: number; nodes?: number; error?: string }

const MAX_DATA = 1024 * 1024;
const PERM = [[1, 'r'], [2, 'w'], [4, 'c'], [8, 'd'], [16, 'a']] as const;

const long = (b: Buffer) => (b && b.length === 8 ? b.readBigInt64BE(0) : 0n);
function stat(s: any): ZkStat {
  const owner = long(s.ephemeralOwner);
  return {
    version: s.version, cversion: s.cversion, aversion: s.aversion, numChildren: s.numChildren, dataLength: s.dataLength,
    ctime: Number(long(s.ctime)), mtime: Number(long(s.mtime)),
    czxid: '0x' + long(s.czxid).toString(16), mzxid: '0x' + long(s.mzxid).toString(16),
    ephemeralOwner: '0x' + owner.toString(16), ephemeral: owner !== 0n,
  };
}

const CODE_CN: Record<number, string> = {
  [-101]: '节点不存在', [-102]: '没有权限（ACL 不允许，检查 digest 账号）', [-103]: '版本冲突：节点已被其他人修改，请刷新后再改',
  [-110]: '节点已存在', [-111]: '节点下还有子节点，不能直接删除', [-115]: '认证失败', [-108]: '临时节点不能有子节点',
};
function zkErr(e: any): Error {
  const code = e?.getCode?.() ?? e?.code;
  return new Error(CODE_CN[code] ? `ZK：${CODE_CN[code]}` : `ZK：${e?.message ?? e}`);
}

export function normPath(p: string) {
  const n = ('/' + p.trim()).replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
  if (/\/\.\.?(\/|$)/.test(n)) throw new Error('路径不能包含 . 或 ..');
  return n;
}

/**
 * Each ZK server gets a 127.0.0.1 relay. The relay dials the server (through the
 * SSH chain if set) and wraps TLS when the connection uses it. The zookeeper
 * client and the four-letter-word probes both speak plain TCP to the relays.
 */
class Relays {
  private servers: net.Server[] = [];
  map = new Map<string, number>();
  constructor(private dial: (host: string, port: number) => Promise<net.Socket>) {}
  async add(host: string, port: number) {
    const srv = net.createServer(async (local) => {
      local.on('error', () => undefined);
      try {
        const remote = await this.dial(host, port);
        remote.on('error', () => local.destroy());
        local.on('close', () => remote.destroy());
        remote.on('close', () => local.destroy());
        local.pipe(remote).pipe(local);
      } catch {
        local.destroy();
      }
    });
    await new Promise<void>((r, j) => { srv.once('error', j); srv.listen(0, '127.0.0.1', () => r()); });
    this.servers.push(srv);
    this.map.set(`${host}:${port}`, (srv.address() as net.AddressInfo).port);
  }
  close() {
    for (const s of this.servers) s.close();
  }
}

export class ZkSession {
  private client?: any;
  private ep!: Endpoint;
  private relays?: Relays;
  private addrs: { host: string; port: number }[] = [];
  version = '';

  constructor(private store: Store, readonly conn: Connection) {}

  get hops() {
    return this.ep?.hops ?? [];
  }

  async open() {
    const c = this.conn;
    const list = c.zk?.servers?.length ? c.zk.servers : [`${c.host}:${c.port}`];
    this.addrs = list.map((s) => { const i = s.lastIndexOf(':'); return { host: s.slice(0, i), port: Number(s.slice(i + 1)) }; });
    this.ep = await endpointFor(this.store, c);
    const t = this.ep.tunnel;
    const tlsOpts = tlsOptions(this.store, c);
    this.relays = new Relays(async (host, port) => {
      const [h, p] = t ? ['127.0.0.1', await t.portFor(host, port)] : [host, port];
      if (!tlsOpts) {
        return await new Promise<net.Socket>((res, rej) => { const s = net.connect(p, h, () => res(s)); s.once('error', rej); });
      }
      const perHost: tls.ConnectionOptions = { servername: net.isIP(host) ? undefined : host };
      if (c.tls?.verify === 'verify-full') perHost.checkServerIdentity = (_x, cert) => tls.checkServerIdentity(host, cert);
      return await new Promise<net.Socket>((res, rej) => { const s = tls.connect({ ...tlsOpts, ...perHost, host: h, port: p }, () => res(s)); s.once('error', rej); });
    });
    try {
      for (const a of this.addrs) await this.relays.add(a.host, a.port);
      const connStr = [...this.relays.map.values()].map((p) => `127.0.0.1:${p}`).join(',') + (c.zk?.chroot ? normPath(c.zk.chroot) : '');
      this.client = zookeeper.createClient(connStr, { sessionTimeout: 30000, spinDelay: 1000, retries: 1 });
      await new Promise<void>((res, rej) => {
        const timer = setTimeout(() => rej(new Error('ZK：连接超时，检查地址、端口、TLS 设置，或是否需要跳板机')), 12000);
        this.client.once('connected', () => { clearTimeout(timer); res(); });
        this.client.on('authenticationFailed', () => { clearTimeout(timer); rej(new Error('ZK：digest 认证失败，检查用户名和密码')); });
        this.client.connect();
      });
      if (c.username) this.client.addAuthInfo('digest', Buffer.from(`${c.username}:${this.store.getSecret('passwords', c.id) ?? ''}`));
      // A harmless read so a failed digest auth surfaces now, not on first click.
      await this.exists('/');
      const srv = await this.fourLetter(this.addrs[0], 'srvr').catch(() => '');
      const v = /Zookeeper version:\s*([0-9.]+)/.exec(srv)?.[1];
      this.version = v ? `ZooKeeper ${v}` : 'ZooKeeper';
      if (this.addrs.length > 1) this.version += ` · ${this.addrs.length} 节点`;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  private call<T>(fn: (cb: (e: any, ...r: any[]) => void) => void): Promise<T[]> {
    return new Promise((res, rej) => fn((e, ...r) => (e ? rej(zkErr(e)) : res(r as T[]))));
  }

  async exists(path: string) {
    const [s] = await this.call<any>((cb) => this.client.exists(normPath(path), cb));
    return s ? stat(s) : null;
  }

  async children(path: string): Promise<ZkChild[]> {
    const p = normPath(path);
    const [names] = await this.call<string[]>((cb) => this.client.getChildren(p, cb));
    const sorted = [...names].sort((a, b) => a.localeCompare(b));
    // Stat each child for counts and the ephemeral marker; cap to keep huge dirs responsive.
    const out: ZkChild[] = [];
    const head = sorted.slice(0, 2000);
    await Promise.all(head.map(async (n) => {
      const cp = (p === '/' ? '' : p) + '/' + n;
      const s = await this.exists(cp).catch(() => null);
      out.push({ name: n, path: cp, numChildren: s?.numChildren ?? 0, ephemeral: !!s?.ephemeral, dataLength: s?.dataLength ?? 0 });
    }));
    out.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of sorted.slice(2000)) out.push({ name: n, path: (p === '/' ? '' : p) + '/' + n, numChildren: 0, ephemeral: false, dataLength: 0 });
    return out;
  }

  async get(path: string) {
    const p = normPath(path);
    const [data, s] = await this.call<any>((cb) => this.client.getData(p, cb));
    const [acls] = await this.call<any[]>((cb) => this.client.getACL(p, cb)).catch(() => [[]]);
    const buf: Buffer = data ?? Buffer.alloc(0);
    const cut = buf.length > MAX_DATA;
    const view = cut ? buf.subarray(0, MAX_DATA) : buf;
    // Binary if it doesn't round-trip as UTF-8 or has control bytes other than whitespace.
    const text = view.toString('utf8');
    const binary = Buffer.from(text, 'utf8').length !== view.length || /[\x00-\x08\x0e-\x1f]/.test(text);
    return {
      path: p, text: binary ? '' : text, hex: view.subarray(0, 64 * 1024).toString('hex'), binary, size: buf.length, truncated: cut,
      stat: stat(s), acl: (acls ?? []).map((a: any) => ({ perms: PERM.filter(([b]) => a.permission & b).map(([, l]) => l).join(''), scheme: a.id.scheme, id: a.id.id })) as ZkAcl[],
    };
  }

  /** Writes with the version read earlier: a concurrent change fails with BAD_VERSION instead of being overwritten. */
  async set(path: string, text: string, version: number) {
    const [s] = await this.call<any>((cb) => this.client.setData(normPath(path), Buffer.from(text, 'utf8'), version, cb));
    return stat(s);
  }

  async create(path: string, text: string, ephemeral: boolean) {
    const mode = ephemeral ? zookeeper.CreateMode.EPHEMERAL : zookeeper.CreateMode.PERSISTENT;
    await this.call((cb) => this.client.create(normPath(path), Buffer.from(text, 'utf8'), mode, cb));
  }

  async remove(path: string, version: number, recursive: boolean) {
    const p = normPath(path);
    if (p === '/' || p === '/zookeeper' || p.startsWith('/zookeeper/')) throw new Error('不能删除根节点或 /zookeeper 系统节点');
    if (recursive) await this.call((cb) => this.client.removeRecursive(p, version, cb));
    else await this.call((cb) => this.client.remove(p, version, cb));
  }

  /** Count of descendants, used to show the size of a recursive delete before confirming. */
  async countTree(path: string, limit = 10000) {
    let n = 0;
    const q = [normPath(path)];
    while (q.length && n < limit) {
      const p = q.shift()!;
      const [kids] = await this.call<string[]>((cb) => this.client.getChildren(p, cb)).catch(() => [[] as string[]]);
      for (const k of kids) { n++; q.push((p === '/' ? '' : p) + '/' + k); }
    }
    return { count: n, capped: n >= limit };
  }

  /** Path search by glob over node names, breadth-first, limited. `*` matches one level, `**` any. */
  async search(pattern: string, limit = 200) {
    const pat = normPath(pattern);
    const segs = pat.split('/').filter(Boolean);
    const out: string[] = [];
    const re = (s: string) => new RegExp('^' + s.replace(/[.+^${}()|[\]\\?]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i');
    const walk = async (base: string, i: number): Promise<void> => {
      if (out.length >= limit) return;
      if (i === segs.length) { out.push(base || '/'); return; }
      const seg = segs[i];
      const [kids] = await this.call<string[]>((cb) => this.client.getChildren(base || '/', cb)).catch(() => [[] as string[]]);
      if (seg === '**') {
        await walk(base, i + 1);
        for (const k of kids) await walk(`${base}/${k}`, i);
        return;
      }
      const r = re(seg);
      for (const k of kids) if (r.test(k) || r.test(decodeURIComponent(k))) await walk(`${base}/${k}`, i + 1);
    };
    await walk('', 0);
    return { paths: [...new Set(out)], capped: out.length >= limit };
  }

  /** Four-letter-word command to one server through its relay. */
  fourLetter(a: { host: string; port: number }, cmd: string): Promise<string> {
    if (!/^(stat|srvr|mntr|ruok|conf|envi|cons|wchs|dump|isro)$/.test(cmd)) return Promise.reject(new Error('不支持的四字命令'));
    const port = this.relays!.map.get(`${a.host}:${a.port}`)!;
    return new Promise((res, rej) => {
      const s = net.connect(port, '127.0.0.1', () => s.write(cmd));
      const chunks: Buffer[] = [];
      s.setTimeout(5000, () => s.destroy(new Error('超时')));
      s.on('data', (d: Buffer) => chunks.push(d));
      s.on('close', () => {
        const t = Buffer.concat(chunks).toString('utf8');
        if (!t) rej(new Error('无返回'));
        else if (/is not executed because it is not in the whitelist/.test(t)) rej(new Error(`${cmd} 不在服务端 4lw.commands.whitelist 中`));
        else res(t);
      });
      s.on('error', rej);
    });
  }

  async servers(): Promise<ZkServer[]> {
    return Promise.all(this.addrs.map(async (a) => {
      const addr = `${a.host}:${a.port}`;
      try {
        const m = await this.fourLetter(a, 'mntr').catch(async () => {
          // mntr may be disabled; srvr is in the default whitelist.
          const s = await this.fourLetter(a, 'srvr');
          return s.replace(/^Mode: (\w+)/m, 'zk_server_state\t$1').replace(/^Latency min\/avg\/max: [\d.]+\/([\d.]+)/m, 'zk_avg_latency\t$1').replace(/^Connections: (\d+)/m, 'zk_num_alive_connections\t$1').replace(/^Outstanding: (\d+)/m, 'zk_outstanding_requests\t$1').replace(/^Node count: (\d+)/m, 'zk_znode_count\t$1');
        });
        const kv = Object.fromEntries(m.split(/\r?\n/).map((l) => l.split('\t').map((x) => x.trim())).filter((x) => x.length === 2));
        return { addr, ok: true, mode: kv.zk_server_state, connections: Number(kv.zk_num_alive_connections), avgLatency: Number(kv.zk_avg_latency), outstanding: Number(kv.zk_outstanding_requests), nodes: Number(kv.zk_znode_count) };
      } catch (e: any) {
        return { addr, ok: false, error: e.message };
      }
    }));
  }

  async runFourLetter(addr: string, cmd: string) {
    const a = this.addrs.find((x) => `${x.host}:${x.port}` === addr) ?? this.addrs[0];
    return this.fourLetter(a, cmd);
  }

  close() {
    try { this.client?.close(); } catch { /* ignore */ }
    this.relays?.close();
    this.ep?.tunnel?.close();
  }
}
