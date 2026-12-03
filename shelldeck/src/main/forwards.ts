import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { Store } from './store';
import { connectChain, explain, SshChain } from './ssh';

/** Persisted forward rule. Lives in data.json (not secret). */
export interface ForwardRule {
  id: string;
  name: string;
  /** SSH connection ids to hop through, in order. The last hop dials the target. */
  via: string[];
  targetHost: string;
  targetPort: number;
  localPort: number;
  autoStart: boolean;
  openBrowser: boolean;
}

export interface ForwardStatus {
  id: string;
  running: boolean;
  error?: string;
  bytesIn: number;
  bytesOut: number;
  conns: number;
}

interface Live {
  server: net.Server;
  chain: SshChain;
  sockets: Set<net.Socket>;
  bytesIn: number;
  bytesOut: number;
}

/** Is a local port free to bind on 127.0.0.1? */
export function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

/** First free port at or above `from` (skips privileged ports). */
export async function suggestPort(from: number): Promise<number> {
  let p = Math.max(1024, from);
  for (let i = 0; i < 200; i++, p++) if (p < 65536 && (await portFree(p))) return p;
  throw new Error('找不到空闲端口');
}

export class Forwards {
  private live = new Map<string, Live>();
  private errors = new Map<string, string>();

  constructor(private store: Store) {}

  private get rules(): ForwardRule[] {
    const d = this.store.data as any;
    d.forwards ??= [];
    return d.forwards;
  }

  list(): { rules: ForwardRule[]; status: ForwardStatus[] } {
    return {
      rules: this.rules,
      status: this.rules.map((r) => {
        const l = this.live.get(r.id);
        return { id: r.id, running: !!l, error: this.errors.get(r.id), bytesIn: l?.bytesIn ?? 0, bytesOut: l?.bytesOut ?? 0, conns: l?.sockets.size ?? 0 };
      }),
    };
  }

  save(rule: ForwardRule): ForwardRule {
    if (!rule.name?.trim()) throw new Error('请填写名称');
    if (!rule.targetHost?.trim()) throw new Error('请填写目标地址');
    if (!(rule.targetPort > 0 && rule.targetPort < 65536)) throw new Error('目标端口无效');
    if (!(rule.localPort >= 1024 && rule.localPort < 65536)) throw new Error('本机端口需在 1024-65535 之间');
    if (!rule.via?.length) throw new Error('请选择经过的跳板');
    for (const id of rule.via) {
      const c = this.store.data.connections.find((x) => x.id === id);
      if (!c || c.type !== 'ssh') throw new Error('跳板必须是 SSH 连接');
    }
    const dup = this.rules.find((r) => r.localPort === rule.localPort && r.id !== rule.id);
    if (dup) throw new Error(`本机端口 ${rule.localPort} 已被「${dup.name}」使用`);
    const r = { ...rule, id: rule.id || randomUUID(), name: rule.name.trim(), targetHost: rule.targetHost.trim() };
    const i = this.rules.findIndex((x) => x.id === r.id);
    if (i >= 0) {
      // Editing a running rule: restart so the new target/port takes effect.
      const wasRunning = this.live.has(r.id);
      this.stop(r.id);
      this.rules[i] = r;
      this.store.save();
      if (wasRunning) this.start(r.id).catch(() => undefined);
    } else {
      this.rules.push(r);
      this.store.save();
    }
    return r;
  }

  remove(id: string) {
    this.stop(id);
    const d = this.store.data as any;
    d.forwards = this.rules.filter((r) => r.id !== id);
    this.store.save();
  }

  async start(id: string): Promise<ForwardStatus> {
    const rule = this.rules.find((r) => r.id === id);
    if (!rule) throw new Error('转发规则不存在');
    if (this.live.has(id)) return this.list().status.find((s) => s.id === id)!;
    this.errors.delete(id);
    if (!(await portFree(rule.localPort))) {
      const msg = `本机端口 ${rule.localPort} 已被其他程序占用`;
      this.errors.set(id, msg);
      throw new Error(msg);
    }
    const hops = rule.via.map((cid) => {
      const c = this.store.data.connections.find((x) => x.id === cid);
      if (!c) throw new Error('跳板连接已被删除');
      return c;
    });
    let chain: SshChain;
    try {
      chain = await connectChain(this.store, hops);
    } catch (e: any) {
      this.errors.set(id, e.message);
      throw e;
    }
    const last = chain.last!;
    const live: Live = { server: net.createServer(), chain, sockets: new Set(), bytesIn: 0, bytesOut: 0 };
    live.server.on('connection', (sock) => {
      live.sockets.add(sock);
      sock.on('close', () => live.sockets.delete(sock));
      sock.on('error', () => undefined);
      last.forwardOut('127.0.0.1', sock.remotePort ?? 0, rule.targetHost, rule.targetPort, (err, stream) => {
        if (err) return sock.destroy();
        stream.on('data', (b: Buffer) => (live.bytesIn += b.length));
        sock.on('data', (b: Buffer) => (live.bytesOut += b.length));
        sock.pipe(stream).pipe(sock);
        stream.on('error', () => sock.destroy());
        stream.on('close', () => sock.destroy());
        sock.on('close', () => stream.destroy());
      });
    });
    // If the SSH link drops, stop the listener so the UI shows it as down.
    last.on('close', () => {
      if (this.live.get(id) === live) {
        this.errors.set(id, 'SSH 连接已断开');
        this.stop(id);
      }
    });
    try {
      await new Promise<void>((resolve, reject) => {
        live.server.once('error', reject);
        // Loopback only: other machines on the LAN must not reach internal services.
        live.server.listen(rule.localPort, '127.0.0.1', () => resolve());
      });
      // Probe the target once so a wrong address fails now, not on first browser hit.
      await new Promise<void>((resolve, reject) =>
        last.forwardOut('127.0.0.1', 0, rule.targetHost, rule.targetPort, (err, s) => {
          if (err) return reject(new Error(`跳板无法访问 ${rule.targetHost}:${rule.targetPort}：${explain(err)}`));
          s.destroy();
          resolve();
        }),
      );
    } catch (e: any) {
      live.server.close();
      chain.close();
      this.errors.set(id, e.message);
      throw e;
    }
    this.live.set(id, live);
    return this.list().status.find((s) => s.id === id)!;
  }

  stop(id: string) {
    const l = this.live.get(id);
    if (!l) return;
    this.live.delete(id);
    for (const s of l.sockets) s.destroy();
    l.server.close();
    l.chain.close();
  }

  /** Start rules marked autoStart; failures are recorded, not thrown. */
  async autoStart() {
    for (const r of this.rules.filter((x) => x.autoStart)) await this.start(r.id).catch(() => undefined);
  }

  stopAll() {
    for (const id of [...this.live.keys()]) this.stop(id);
  }
}
