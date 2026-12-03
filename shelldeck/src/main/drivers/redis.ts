import Redis, { Cluster } from 'ioredis';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, explain, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';

export interface KeyInfo {
  key: string;
  type: string;
  ttl: number;
}

export interface KeyValue {
  key: string;
  type: string;
  ttl: number;
  /** string: string; hash: [field, value][]; list/set: string[]; zset: [member, score][]; stream: entries. */
  value: unknown;
  truncated: boolean;
  size: number;
  /** MEMORY USAGE in bytes, when the server allows it. */
  bytes?: number;
}

const PREVIEW = 500;

function parseNode(s: string): { host: string; port: number } {
  const i = s.lastIndexOf(':');
  return { host: s.slice(0, i), port: Number(s.slice(i + 1)) };
}

export class RedisSession {
  private client!: Redis | Cluster;
  private ep!: Endpoint;
  info = '';

  constructor(private store: Store, readonly conn: Connection) {}

  async open() {
    const c = this.conn;
    this.ep = await endpointFor(this.store, c);
    const tls = tlsOptions(this.store, c);
    const auth = { username: c.username || undefined, password: this.store.getSecret('passwords', c.id) || undefined };
    const common = { connectTimeout: 10000, maxRetriesPerRequest: 1, lazyConnect: true, enableReadyCheck: true };
    try {
      if (c.redis?.mode === 'cluster') {
        const seeds = (c.redis.nodes?.length ? c.redis.nodes : [`${c.host}:${c.port}`]).map(parseNode);
        let natMap: Record<string, { host: string; port: number }> | undefined;
        let startup = seeds;
        if (this.ep.tunnel) {
          // Cluster redirects name real node addresses; map each to its own tunnel port.
          const ports = await this.ep.tunnel.openMany(seeds);
          natMap = {};
          for (const [k, p] of ports) natMap[k] = { host: '127.0.0.1', port: p };
          startup = [...ports.values()].map((p) => ({ host: '127.0.0.1', port: p }));
        }
        this.client = new Cluster(startup, {
          natMap,
          lazyConnect: true,
          slotsRefreshTimeout: 10000,
          redisOptions: { ...auth, ...common, tls },
        });
      } else {
        this.client = new Redis({ host: this.ep.host, port: this.ep.port, db: c.redis?.db ?? 0, ...auth, ...common, tls });
      }
      // ioredis surfaces auth/connection failures on the 'error' event; connect()
      // itself may reject with a generic "Connection is closed". Keep the last
      // real error so we can report WRONGPASS/NOAUTH instead of the generic one.
      let lastErr: any;
      this.client.on('error', (e) => (lastErr = e));
      try {
        await this.client.connect();
      } catch (e) {
        throw lastErr ?? e;
      }
      const server = await this.client.info('server');
      this.info = /redis_version:([^\r\n]+)/.exec(server)?.[1] ?? '';
    } catch (e: any) {
      this.close();
      const msg = String(e?.message ?? e);
      if (/WRONGPASS|invalid username|NOAUTH/i.test(msg)) throw new Error('Redis：密码或 ACL 用户不正确');
      if (/NOAUTH|without any password/i.test(msg)) throw new Error('Redis：需要密码');
      throw new Error(`Redis：${explain(e)}`);
    }
  }

  get hops() {
    return this.ep?.hops ?? [];
  }

  /** One SCAN page. For clusters, scans every master and merges. */
  async scan(pattern: string, cursor: string, count = 200): Promise<{ cursor: string; keys: KeyInfo[]; total?: number }> {
    const match = pattern || '*';
    let keys: string[] = [];
    let next = '0';
    if (this.client instanceof Cluster) {
      // Cursor encodes "<nodeIndex>:<nodeCursor>".
      const masters = this.client.nodes('master');
      let [ni, nc] = cursor === '0' ? [0, '0'] : cursor.split(':').map(String);
      let idx = Number(ni);
      while (idx < masters.length && keys.length < count) {
        const [c2, ks] = await masters[idx].scan(nc, 'MATCH', match, 'COUNT', count);
        keys.push(...ks);
        if (c2 === '0') {
          idx++;
          nc = '0';
        } else nc = c2;
      }
      next = idx >= masters.length ? '0' : `${idx}:${nc}`;
    } else {
      const [c2, ks] = await this.client.scan(cursor, 'MATCH', match, 'COUNT', count);
      keys = ks;
      next = c2;
    }
    const uniq = [...new Set(keys)];
    const meta = await Promise.all(
      uniq.map(async (k) => {
        const [type, ttl] = await Promise.all([this.client.type(k), this.client.ttl(k)]);
        return { key: k, type, ttl };
      }),
    );
    // Total key count for "已扫描 N / 总数" (design). DBSIZE is O(1); clusters sum the masters.
    let total: number | undefined;
    try {
      total = this.client instanceof Cluster
        ? (await Promise.all(this.client.nodes('master').map((n) => n.dbsize()))).reduce((a, b) => a + b, 0)
        : await this.client.dbsize();
    } catch {
      /* DBSIZE not permitted */
    }
    return { cursor: next, keys: meta, total };
  }

  async get(key: string): Promise<KeyValue> {
    const r = this.client;
    const [type, ttl] = await Promise.all([r.type(key), r.ttl(key)]);
    let value: unknown = null;
    let size = 0;
    let truncated = false;
    switch (type) {
      case 'string':
        value = await r.get(key);
        size = (value as string)?.length ?? 0;
        break;
      case 'hash': {
        size = await r.hlen(key);
        const [, flat] = await r.hscan(key, '0', 'COUNT', PREVIEW);
        const pairs: [string, string][] = [];
        for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
        value = pairs;
        truncated = pairs.length < size;
        break;
      }
      case 'list':
        size = await r.llen(key);
        value = await r.lrange(key, 0, PREVIEW - 1);
        truncated = size > PREVIEW;
        break;
      case 'set': {
        size = await r.scard(key);
        const [, members] = await r.sscan(key, '0', 'COUNT', PREVIEW);
        value = members;
        truncated = members.length < size;
        break;
      }
      case 'zset': {
        size = await r.zcard(key);
        const flat = await r.zrange(key, '0', String(PREVIEW - 1), 'WITHSCORES');
        const pairs: [string, string][] = [];
        for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]]);
        value = pairs;
        truncated = size > PREVIEW;
        break;
      }
      case 'stream':
        size = await r.xlen(key);
        value = await r.xrevrange(key, '+', '-', 'COUNT', '100');
        truncated = size > 100;
        break;
      case 'none':
        throw new Error('key 不存在或已过期');
    }
    // MEMORY USAGE for the 大小 field in the key header. Not available on every build or ACL, and
    // on a cluster the command must run on the key's node: treat any failure as "unknown".
    let bytes: number | undefined;
    try {
      const n = await (r as any).memory('USAGE', key);
      if (typeof n === 'number') bytes = n;
    } catch {
      /* no MEMORY USAGE permission or not supported */
    }
    return { key, type, ttl, value, truncated, size, bytes };
  }

  async exists(key: string) {
    return (await this.client.exists(key)) === 1;
  }

  /**
   * Create a key from structured input. `mode`: 'new' fails if the key exists,
   * 'replace' deletes it first, 'merge' adds to it (type must match).
   * Runs as one MULTI so a half-written key is never left behind.
   */
  async create(key: string, type: string, items: string[][], ttl: number | undefined, mode: 'new' | 'replace' | 'merge') {
    const r = this.client;
    const cur = await r.type(key);
    if (cur !== 'none') {
      if (mode === 'new') return { exists: true as const, type: cur };
      if (mode === 'merge' && cur !== type) throw new Error(`已有的 key 是 ${cur} 类型，不能按 ${type} 合并`);
    }
    if (!items.length && type !== 'string') throw new Error('至少填写一项内容');
    const m = r.multi();
    if (cur !== 'none' && mode === 'replace') m.del(key);
    switch (type) {
      case 'string': m.set(key, items[0]?.[0] ?? ''); break;
      case 'hash': m.hset(key, ...items.flatMap(([f, v]) => [f, v ?? ''])); break;
      case 'list': m.rpush(key, ...items.map(([v]) => v)); break;
      case 'set': m.sadd(key, ...items.map(([v]) => v)); break;
      case 'zset': {
        const args: (string | number)[] = [];
        for (const [mem, sc] of items) {
          const n = Number(sc);
          if (!Number.isFinite(n)) throw new Error(`成员 ${mem} 的分数不是数字`);
          args.push(n, mem);
        }
        m.zadd(key, ...args);
        break;
      }
      case 'stream': m.xadd(key, '*', ...items.flatMap(([f, v]) => [f, v ?? ''])); break;
      default: throw new Error(`不支持的类型 ${type}`);
    }
    if (ttl && ttl > 0) m.expire(key, Math.floor(ttl));
    const res = await m.exec();
    const err = res?.find(([e]) => e)?.[0];
    if (err) throw err;
    return { exists: false as const };
  }

  /** Single-element edits on an existing collection. Values go as separate args, never parsed. */
  async edit(key: string, op: string, a: string, b?: string, c?: string) {
    const r = this.client;
    switch (op) {
      case 'hset': return r.hset(key, a, b ?? '');
      case 'hrename': {
        // Rename a hash field: write new, delete old, atomically.
        if (!c) throw new Error('缺少新字段名');
        const res = await r.multi().hset(key, c, b ?? '').hdel(key, a).exec();
        return res?.length;
      }
      case 'hdel': return r.hdel(key, a);
      case 'lset': return r.lset(key, Number(a), b ?? '');
      case 'rpush': return r.rpush(key, a);
      case 'lpush': return r.lpush(key, a);
      case 'lremAt': {
        // LREM by value can hit duplicates; mark the exact index first, then remove the marker.
        const marker = `__shelldeck_del_${Date.now()}_${Math.random().toString(36).slice(2)}`;
        const res = await r.multi().lset(key, Number(a), marker).lrem(key, 1, marker).exec();
        const err = res?.find(([e]) => e)?.[0];
        if (err) throw err;
        return 1;
      }
      case 'sadd': return r.sadd(key, a);
      case 'srem': return r.srem(key, a);
      case 'sreplace': { const res = await r.multi().srem(key, a).sadd(key, b ?? '').exec(); return res?.length; }
      case 'zadd': {
        const n = Number(b);
        if (!Number.isFinite(n)) throw new Error('分数必须是数字');
        return r.zadd(key, n, a);
      }
      case 'zrem': return r.zrem(key, a);
      case 'zreplace': {
        const n = Number(c);
        if (!Number.isFinite(n)) throw new Error('分数必须是数字');
        const res = await r.multi().zrem(key, a).zadd(key, n, b ?? '').exec();
        return res?.length;
      }
      case 'set': return r.set(key, a, 'KEEPTTL');
      case 'xdel': return r.xdel(key, a);
      case 'xadd': return r.xadd(key, '*', ...JSON.parse(a) as string[]);
      case 'expire': return Number(a) > 0 ? r.expire(key, Math.floor(Number(a))) : r.persist(key);
      case 'rename': {
        if (!a) throw new Error('缺少新 key 名');
        if (await this.exists(a)) throw new Error(`key ${a} 已存在`);
        return r.renamenx(key, a);
      }
      default: throw new Error(`不支持的操作 ${op}`);
    }
  }

  async exec(argv: string[]): Promise<unknown> {
    const [cmd, ...args] = argv;
    return (this.client as any).call(cmd, ...args);
  }

  close() {
    try {
      this.client?.disconnect();
    } catch {
      /* already closed */
    }
    this.ep?.tunnel?.close();
  }
}
