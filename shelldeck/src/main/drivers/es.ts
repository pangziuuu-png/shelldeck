import http from 'node:http';
import https from 'node:https';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';

export interface EsResp { status: number; ms: number; body: any; text: string }
export interface EsIndex { index: string; health: string; status: string; pri: number; rep: number; docs: number; size: number; aliases: string[] }
export interface EsNode { name: string; ip: string; master: boolean; roles: string; heap: number; disk: number; diskUsed: number; cpu: number; load: string }

const MAX_BODY = 20 * 1024 * 1024;

export function esError(status: number, body: any, text: string): string {
  const e = body?.error;
  if (status === 401) return 'ES：用户名密码或 API Key 不正确';
  if (status === 403) return `ES：没有权限（${e?.reason ?? ''}）`;
  if (e) return `ES ${status}：${e.type ?? ''} ${e.reason ?? ''}${e.root_cause?.[0]?.reason && e.root_cause[0].reason !== e.reason ? ' · ' + e.root_cause[0].reason : ''}`.trim();
  return `ES ${status}：${text.slice(0, 300)}`;
}

export class EsSession {
  private ep!: Endpoint;
  version = '';
  cluster = '';

  constructor(private store: Store, readonly conn: Connection) {}

  get hops() {
    return this.ep?.hops ?? [];
  }

  async open() {
    this.ep = await endpointFor(this.store, this.conn);
    try {
      const r = await this.req('GET', '/');
      if (r.status >= 400) throw new Error(esError(r.status, r.body, r.text));
      this.version = `Elasticsearch ${r.body?.version?.number ?? ''}`.trim();
      this.cluster = r.body?.cluster_name ?? '';
    } catch (e: any) {
      this.close();
      throw e;
    }
  }

  /** Raw REST call. Body is sent as JSON, or NDJSON for _bulk / _msearch. */
  req(method: string, path: string, body?: string): Promise<EsResp> {
    const c = this.conn;
    const tls = tlsOptions(this.store, c);
    const mod = tls ? https : http;
    const p = '/' + path.trim().replace(/^\/+/, '');
    const headers: Record<string, string | number> = { Host: `${c.host}:${c.port}`, Accept: 'application/json' };
    const secret = this.store.getSecret('passwords', c.id) ?? '';
    if (c.es?.auth === 'apikey' && secret) headers.Authorization = `ApiKey ${secret}`;
    else if (c.username) headers.Authorization = 'Basic ' + Buffer.from(`${c.username}:${secret}`).toString('base64');
    if (body !== undefined && body !== '') {
      headers['Content-Type'] = /(^|\/)_(bulk|msearch)(\/|\?|$)/.test(p) ? 'application/x-ndjson' : 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const t0 = Date.now();
    return new Promise((resolve, reject) => {
      const rq = mod.request({ host: this.ep.host, port: this.ep.port, method: method.toUpperCase(), path: p, headers, timeout: 60000, ...(tls ?? {}) }, (res) => {
        const chunks: Buffer[] = [];
        let n = 0;
        res.on('data', (d: Buffer) => {
          n += d.length;
          if (n > MAX_BODY) { rq.destroy(new Error('返回结果超过 20MB，请加 size 或过滤条件')); return; }
          chunks.push(d);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: any = undefined;
          try { parsed = text ? JSON.parse(text) : undefined; } catch { /* _cat text */ }
          resolve({ status: res.statusCode ?? 0, ms: Date.now() - t0, body: parsed, text });
        });
      });
      rq.on('timeout', () => rq.destroy(new Error('ES：请求超时（60 秒）')));
      rq.on('error', (e: any) => reject(new Error(
        e.code === 'ECONNREFUSED' ? 'ES：连接被拒绝，检查地址和端口'
          : e.code === 'ECONNRESET' && !tls ? 'ES：连接被重置，服务端可能要求 HTTPS，请在连接里启用 TLS'
            : /certificate|self.signed|unable to verify/i.test(e.message) ? `ES：证书校验失败（${e.message}）` : e.message)));
      if (headers['Content-Length']) rq.write(body);
      rq.end();
    });
  }

  private async json(method: string, path: string, body?: string) {
    const r = await this.req(method, path, body);
    if (r.status >= 400) throw new Error(esError(r.status, r.body, r.text));
    return r.body;
  }

  async overview() {
    const [health, stats] = await Promise.all([this.json('GET', '/_cluster/health'), this.json('GET', '/_cluster/stats?filter_path=indices.count,indices.docs.count,indices.store.size_in_bytes,nodes.count.total')]);
    let unassignedReason: string | undefined;
    if (health.unassigned_shards > 0) {
      const ex = await this.req('GET', '/_cluster/allocation/explain');
      if (ex.status < 400) {
        const b = ex.body;
        const why = b?.node_allocation_decisions?.[0]?.deciders?.[0]?.explanation ?? b?.allocate_explanation ?? b?.unassigned_info?.reason;
        unassignedReason = `${b?.index ?? ''}[${b?.shard ?? ''}]${b?.primary ? ' 主分片' : ' 副本'}：${why ?? '未知'}`;
      }
    }
    return {
      cluster: health.cluster_name, status: health.status, nodes: health.number_of_nodes,
      activeShards: health.active_shards, unassigned: health.unassigned_shards, relocating: health.relocating_shards, initializing: health.initializing_shards,
      indices: stats.indices?.count ?? 0, docs: stats.indices?.docs?.count ?? 0, store: stats.indices?.store?.size_in_bytes ?? 0, unassignedReason,
    };
  }

  async indices(): Promise<EsIndex[]> {
    const [cat, al] = await Promise.all([
      this.json('GET', '/_cat/indices?format=json&bytes=b&expand_wildcards=all&h=index,health,status,pri,rep,docs.count,store.size'),
      this.json('GET', '/_cat/aliases?format=json&h=alias,index').catch(() => []),
    ]);
    const aliases = new Map<string, string[]>();
    for (const a of al as any[]) aliases.set(a.index, [...(aliases.get(a.index) ?? []), a.alias]);
    return (cat as any[])
      .map((i) => ({ index: i.index, health: i.health ?? '', status: i.status, pri: Number(i.pri) || 0, rep: Number(i.rep) || 0, docs: Number(i['docs.count']) || 0, size: Number(i['store.size']) || 0, aliases: aliases.get(i.index) ?? [] }))
      .sort((a, b) => Number(a.index.startsWith('.')) - Number(b.index.startsWith('.')) || a.index.localeCompare(b.index));
  }

  async nodes(): Promise<EsNode[]> {
    const r = await this.json('GET', '/_cat/nodes?format=json&bytes=b&h=name,ip,master,node.role,heap.percent,disk.total,disk.used,disk.used_percent,cpu,load_1m');
    return (r as any[]).map((n) => ({ name: n.name, ip: n.ip, master: n.master === '*', roles: n['node.role'], heap: Number(n['heap.percent']) || 0, disk: Number(n['disk.total']) || 0, diskUsed: Number(n['disk.used_percent']) || 0, cpu: Number(n.cpu) || 0, load: n.load_1m ?? '' }));
  }

  async shards(index?: string) {
    const r = await this.json('GET', `/_cat/shards${index ? '/' + encodeURIComponent(index) : ''}?format=json&bytes=b&h=index,shard,prirep,state,docs,store,node,unassigned.reason`);
    return (r as any[]).map((s) => ({ index: s.index, shard: Number(s.shard), primary: s.prirep === 'p', state: s.state, docs: Number(s.docs) || 0, size: Number(s.store) || 0, node: s.node ?? '', reason: s['unassigned.reason'] ?? '' }));
  }

  async mapping(index: string) {
    return this.json('GET', `/${encodeURIComponent(index)}/_mapping`);
  }

  /** Field names for autocomplete, flattened (a.b.c). */
  /** Flattened field names with their mapping type, for autocomplete. Aliases resolve to concrete indices. */
  async fields(index: string): Promise<{ name: string; type: string }[]> {
    const m = await this.req('GET', `/${encodeURIComponent(index)}/_mapping`);
    if (m.status >= 400) return [];
    const out = new Map<string, string>();
    const walk = (props: any, pre: string) => {
      for (const [k, v] of Object.entries<any>(props ?? {})) {
        if (v.properties) { out.set(pre + k, 'object'); walk(v.properties, pre + k + '.'); }
        else out.set(pre + k, v.type ?? '?');
        if (v.fields) for (const [f, fv] of Object.entries<any>(v.fields)) out.set(`${pre}${k}.${f}`, fv.type ?? 'keyword');
      }
    };
    for (const v of Object.values<any>(m.body ?? {})) walk(v.mappings?.properties, '');
    return [...out].map(([name, type]) => ({ name, type })).sort((a, b) => a.name.localeCompare(b.name));
  }

  close() {
    this.ep?.tunnel?.close();
  }
}
