import http from 'node:http';
import https from 'node:https';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';

export interface NNamespace { id: string; name: string; count: number }
export interface NConfigItem { dataId: string; group: string; type: string; md5?: string; modified?: number }
export interface NConfig { dataId: string; group: string; tenant: string; content: string; type: string; md5: string; modified?: number; desc?: string }
export interface NHistory { nid: string; opType: string; srcUser: string; modified: number; md5?: string }
export interface NService { name: string; group: string; instances: number; healthy: number }
export interface NInstance { ip: string; port: number; healthy: boolean; enabled: boolean; weight: number; cluster: string; ephemeral: boolean; metadata: Record<string, string> }
export interface NNode { address: string; state: string; leader: boolean; version?: string }

/** Nacos Open API v1 over HTTP(S). Works with Nacos 1.x and 2.x servers. */
export class NacosSession {
  private ep!: Endpoint;
  private token?: string;
  private tokenAt = 0;
  private tokenTtl = 0;
  version = '';

  constructor(private store: Store, readonly conn: Connection) {}

  get hops() {
    return this.ep?.hops ?? [];
  }

  private get base() {
    const p = (this.conn.nacos?.contextPath ?? '/nacos').replace(/\/+$/, '');
    return p.startsWith('/') || p === '' ? p : '/' + p;
  }

  async open() {
    this.ep = await endpointFor(this.store, this.conn);
    try {
      await this.login();
      const st = await this.req<any>('GET', '/v1/console/server/state').catch(() => null);
      this.version = st?.version ? `Nacos ${st.version}` : 'Nacos';
      if (st?.standalone_mode) this.version += ` · ${st.standalone_mode === 'standalone' ? '单机' : '集群'}`;
    } catch (e) {
      this.close();
      throw e;
    }
  }

  private async login() {
    const user = this.conn.username;
    if (!user) return;
    const r = await this.raw('POST', '/v1/auth/login', undefined, { username: user, password: this.store.getSecret('passwords', this.conn.id) ?? '' }, false);
    if (r.status === 403 || r.status === 401) throw new Error('Nacos：用户名或密码错误');
    if (r.status >= 400) throw new Error(`Nacos 登录失败：HTTP ${r.status} ${r.body.slice(0, 200)}`);
    const j = JSON.parse(r.body);
    this.token = j.accessToken;
    this.tokenTtl = (Number(j.tokenTtl) || 18000) * 1000;
    this.tokenAt = Date.now();
  }

  private raw(method: string, path: string, query?: Record<string, string | number | undefined>, form?: Record<string, string | undefined>, auth = true): Promise<{ status: number; body: string }> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(query ?? {})) if (v !== undefined) q.set(k, String(v));
    if (auth && this.token) q.set('accessToken', this.token);
    const body = form ? new URLSearchParams(Object.entries(form).filter(([, v]) => v !== undefined) as [string, string][]).toString() : undefined;
    const tls = tlsOptions(this.store, this.conn);
    const mod = tls ? https : http;
    return new Promise((resolve, reject) => {
      const rq = mod.request({
        host: this.ep.host, port: this.ep.port, method,
        path: `${this.base}${path}${q.toString() ? '?' + q : ''}`,
        // Real host in Host/SNI even when dialling a local tunnel port.
        headers: { Host: `${this.conn.host}:${this.conn.port}`, ...(body ? { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(body) } : {}) },
        timeout: 15000,
        ...(tls ?? {}),
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      rq.on('timeout', () => rq.destroy(new Error('Nacos：请求超时')));
      rq.on('error', (e: any) => reject(new Error(e.code === 'ECONNREFUSED' ? 'Nacos：连接被拒绝，检查地址和端口' : /certificate|self.signed/i.test(e.message) ? `Nacos：证书校验失败（${e.message}）` : e.message)));
      if (body) rq.write(body);
      rq.end();
    });
  }

  private async req<T>(method: string, path: string, query?: Record<string, string | number | undefined>, form?: Record<string, string | undefined>): Promise<T> {
    if (this.token && Date.now() - this.tokenAt > this.tokenTtl * 0.8) await this.login();
    let r = await this.raw(method, path, query, form);
    if ((r.status === 403 || r.status === 401) && this.conn.username) {
      await this.login();
      r = await this.raw(method, path, query, form);
    }
    if (r.status === 403) throw new Error('Nacos：没有权限（开启了鉴权但未登录，或账号没有该命名空间的权限）');
    if (r.status === 404) throw new Error(`Nacos：接口不存在 ${path}，检查上下文路径（默认 /nacos）`);
    if (r.status >= 400) throw new Error(`Nacos：HTTP ${r.status} ${r.body.slice(0, 300)}`);
    try {
      return JSON.parse(r.body) as T;
    } catch {
      return r.body as unknown as T;
    }
  }

  async namespaces(): Promise<NNamespace[]> {
    const r = await this.req<any>('GET', '/v1/console/namespaces');
    return (r.data ?? []).map((n: any) => ({ id: n.namespace ?? '', name: n.namespaceShowName || n.namespace || 'public', count: n.configCount ?? 0 }));
  }

  async nodes(): Promise<NNode[]> {
    const r = await this.req<any>('GET', '/v1/core/cluster/nodes').catch(() => null);
    const list = r?.data ?? [];
    return list.map((n: any) => ({
      address: n.address, state: n.state,
      leader: !!n.extendInfo?.raftMetaData?.metaDataMap && Object.values(n.extendInfo.raftMetaData.metaDataMap as Record<string, any>).some((m: any) => m.leader === n.address || m.leader?.startsWith?.(n.address)),
      version: n.extendInfo?.version,
    }));
  }

  async configs(tenant: string, opts: { dataId?: string; group?: string; page?: number; size?: number }) {
    const r = await this.req<any>('GET', '/v1/cs/configs', {
      search: 'blur', dataId: opts.dataId ? `*${opts.dataId}*` : '', group: opts.group ? opts.group : '',
      tenant, pageNo: opts.page ?? 1, pageSize: opts.size ?? 100,
    });
    return {
      total: r.totalCount ?? 0,
      items: (r.pageItems ?? []).map((c: any) => ({ dataId: c.dataId, group: c.group, type: c.type || guessType(c.dataId), md5: c.md5, modified: c.lastModified })) as NConfigItem[],
    };
  }

  async config(tenant: string, group: string, dataId: string): Promise<NConfig | null> {
    const r = await this.raw('GET', '/v1/cs/configs', { dataId, group, tenant, show: 'all' });
    if (r.status === 404 || (r.status === 200 && !r.body)) return null;
    if (r.status === 403 && this.conn.username) { await this.login(); return this.config(tenant, group, dataId); }
    if (r.status >= 400) throw new Error(`Nacos：HTTP ${r.status} ${r.body.slice(0, 300)}`);
    const j = JSON.parse(r.body);
    return { dataId, group, tenant, content: j.content ?? '', type: j.type || guessType(dataId), md5: j.md5 ?? '', modified: j.modifyTime ?? j.lastModified, desc: j.desc };
  }

  /**
   * Publish with compare-and-swap on md5 so an edit made by someone else since
   * we loaded the config is not overwritten. A missing `casMd5` creates a new config.
   */
  async publish(tenant: string, group: string, dataId: string, content: string, type: string, casMd5?: string) {
    if (casMd5 !== undefined) {
      // Check first: older servers ignore casMd5 and would overwrite silently.
      const cur = await this.config(tenant, group, dataId);
      if (cur && cur.md5 !== casMd5) throw new Error('配置已被其他人修改，请先刷新查看最新内容，再重新修改');
    }
    const r = await this.req<any>('POST', '/v1/cs/configs', undefined, { dataId, group, tenant, content, type, casMd5: casMd5 || undefined });
    if (r !== true && r !== 'true') throw new Error(`Nacos 发布失败：${JSON.stringify(r).slice(0, 200)}`);
  }

  async remove(tenant: string, group: string, dataId: string) {
    const r = await this.req<any>('DELETE', '/v1/cs/configs', { dataId, group, tenant });
    if (r !== true && r !== 'true') throw new Error(`Nacos 删除失败：${JSON.stringify(r).slice(0, 200)}`);
  }

  async history(tenant: string, group: string, dataId: string): Promise<NHistory[]> {
    const r = await this.req<any>('GET', '/v1/cs/history', { search: 'accurate', dataId, group, tenant, pageNo: 1, pageSize: 100 });
    return (r.pageItems ?? []).map((h: any) => ({ nid: String(h.id), opType: (h.opType ?? '').trim(), srcUser: h.srcUser ?? '', modified: h.lastModifiedTime ? Date.parse(h.lastModifiedTime) || h.lastModifiedTime : 0, md5: h.md5 }));
  }

  async historyDetail(tenant: string, group: string, dataId: string, nid: string): Promise<string> {
    const r = await this.req<any>('GET', '/v1/cs/history', { nid, dataId, group, tenant });
    return r.content ?? '';
  }

  async listeners(tenant: string, group: string, dataId: string) {
    const r = await this.req<any>('GET', '/v1/cs/configs/listener', { dataId, group, tenant });
    return Object.entries((r.lisentersGroupkeyStatus ?? r.listenersGroupkeyStatus ?? {}) as Record<string, string>).map(([ip, md5]) => ({ ip, md5 }));
  }

  async services(ns: string, group?: string): Promise<NService[]> {
    const r = await this.req<any>('GET', '/v1/ns/service/list', { pageNo: 1, pageSize: 500, namespaceId: ns, groupName: group || undefined });
    const names: string[] = r.doms ?? [];
    const out: NService[] = [];
    await Promise.all(names.map(async (raw) => {
      const g = group || 'DEFAULT_GROUP';
      const ins = await this.instances(ns, g, raw).catch(() => [] as NInstance[]);
      out.push({ name: raw, group: g, instances: ins.length, healthy: ins.filter((i) => i.healthy).length });
    }));
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  /**
   * All instances including ones taken offline. The client API (/ns/instance/list)
   * hides disabled instances, which would make an offlined instance impossible to
   * bring back from here, so the console catalog API is used, per cluster.
   */
  async instances(ns: string, group: string, service: string): Promise<NInstance[]> {
    let hosts: any[] | undefined;
    try {
      const svc = await this.req<any>('GET', '/v1/ns/catalog/service', { serviceName: service, groupName: group, namespaceId: ns });
      const clusters: string[] = (svc.clusters ?? []).map((c: any) => c.name);
      hosts = [];
      for (const cl of clusters.length ? clusters : ['DEFAULT']) {
        const r = await this.req<any>('GET', '/v1/ns/catalog/instances', { serviceName: service, groupName: group, namespaceId: ns, clusterName: cl, pageNo: 1, pageSize: 1000 });
        hosts.push(...(r.list ?? []));
      }
    } catch {
      hosts = undefined;
    }
    if (!hosts) {
      const r = await this.req<any>('GET', '/v1/ns/instance/list', { serviceName: service, groupName: group, namespaceId: ns, healthyOnly: 'false' });
      hosts = r.hosts ?? [];
    }
    return hosts!.map((i: any) => ({ ip: i.ip, port: i.port, healthy: !!i.healthy, enabled: i.enabled !== false, weight: i.weight ?? 1, cluster: i.clusterName ?? '', ephemeral: i.ephemeral !== false, metadata: i.metadata ?? {} }));
  }

  /** Take an instance out of rotation (enabled=false) or put it back, without stopping it. */
  async setInstanceEnabled(ns: string, group: string, service: string, ip: string, port: number, enabled: boolean, ephemeral: boolean, cluster: string) {
    const r = await this.req<any>('PUT', '/v1/ns/instance', { serviceName: service, groupName: group, namespaceId: ns, ip, port, enabled: String(enabled), ephemeral: String(ephemeral), clusterName: cluster || undefined });
    if (r !== 'ok' && r !== true) throw new Error(`Nacos：${JSON.stringify(r).slice(0, 200)}`);
  }

  close() {
    this.ep?.tunnel?.close();
  }
}

export function guessType(dataId: string) {
  const m = /\.(ya?ml|json|properties|xml|txt|html|toml)$/i.exec(dataId);
  if (!m) return 'text';
  const e = m[1].toLowerCase();
  return e === 'yml' ? 'yaml' : e;
}
