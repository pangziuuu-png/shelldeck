import net from 'node:net';
import tls from 'node:tls';
import { Kafka, Admin, AssignerProtocol, logLevel, SASLOptions } from 'kafkajs';
import { Connection } from '../types';
import { Store } from '../store';
import { endpointFor, Endpoint } from '../ssh';
import { tlsOptions } from '../certs';

export interface KBroker { nodeId: number; host: string; port: number; controller: boolean }
export interface KTopic { name: string; partitions: number; replicas: number; internal: boolean; underReplicated: number }
export interface KGroup { groupId: string; state: string; members: number; protocolType: string }
export interface KLagRow {
  topic: string;
  partition: number;
  /** Committed offset, -1 when the group never committed on this partition. */
  offset: string;
  high: string;
  low: string;
  lag: number;
  /** "clientId · host" of the member assigned to this partition, if any. */
  consumer?: string;
}
export interface KGroupDetail {
  groupId: string;
  state: string;
  members: { memberId: string; clientId: string; host: string; assignments: { topic: string; partitions: number[] }[] }[];
  rows: KLagRow[];
  totalLag: number;
  at: number;
}
export interface KMessage {
  partition: number;
  offset: string;
  timestamp: string;
  key: string | null;
  value: string | null;
  headers: Record<string, string>;
  size: number;
  truncated: boolean;
}
export type ResetTarget =
  | { kind: 'earliest' }
  | { kind: 'latest' }
  | { kind: 'datetime'; ts: number }
  | { kind: 'offset'; partition: number; offset: string };
export interface ResetPlan { partition: number; from: string; to: string; lagBefore: number; lagAfter: number }

const MSG_PREVIEW = 64 * 1024;

const bufText = (b: Buffer | null | undefined) => {
  if (!b) return { text: null as string | null, cut: false };
  const cut = b.length > MSG_PREVIEW;
  return { text: (cut ? b.subarray(0, MSG_PREVIEW) : b).toString('utf8'), cut };
};

/** Undocumented but stable: Kafka keeps its cluster factory under a private symbol. Used only for raw Fetch. */
function clusterFactory(k: Kafka): (opts: object) => any {
  const sym = Object.getOwnPropertySymbols(k).find((s) => s.description === 'private:Kafka:createCluster');
  if (!sym) throw new Error('kafkajs 内部接口变化，消息浏览不可用');
  return (k as any)[sym];
}

/** Topic config names are dotted lowercase words; values are plain strings. */
function checkConfigs(c: Record<string, string>) {
  for (const [k, v] of Object.entries(c)) {
    if (!/^[a-z][a-z0-9.\-]{1,80}$/.test(k)) throw new Error(`配置项名称不合法：${k}`);
    if (typeof v !== 'string' || v.length > 1000) throw new Error(`配置项 ${k} 的值不合法`);
  }
}

export function kafkaError(e: any): string {
  const m = String(e?.message ?? e);
  const t = String(e?.type ?? '');
  if (/SASL|Authentication|SaslAuthenticate/i.test(m + t)) return 'Kafka：SASL 认证失败，检查用户名、密码和机制';
  if (/ECONNREFUSED/.test(m)) return 'Kafka：连接被拒绝，检查地址和端口';
  if (/Connection timeout|ETIMEDOUT/i.test(m)) return 'Kafka：连接超时，检查网络、端口或是否需要跳板机';
  if (/self.signed|unable to verify|certificate/i.test(m)) return `Kafka：证书校验失败（${m}）`;
  if (/GROUP_SUBSCRIBED_TO_TOPIC|UNKNOWN_MEMBER_ID|REBALANCE_IN_PROGRESS|non-empty|not empty/i.test(m + t))
    return '消费组还有在线成员，Kafka 不允许重置 Offset。请先停掉该组的消费者';
  return m;
}

export class KafkaSession {
  private kafka!: Kafka;
  private admin!: Admin;
  private cluster?: any;
  private ep!: Endpoint;
  version = '';

  constructor(private store: Store, readonly conn: Connection) {}

  get hops() {
    return this.ep?.hops ?? [];
  }

  async open() {
    const c = this.conn;
    this.ep = await endpointFor(this.store, c);
    const ssl = tlsOptions(this.store, c);
    const mech = c.kafka?.sasl ?? 'none';
    const sasl: SASLOptions | undefined = mech === 'none' ? undefined
      : { mechanism: mech, username: c.username ?? '', password: this.store.getSecret('passwords', c.id) ?? '' } as SASLOptions;
    const seeds = c.kafka?.brokers?.length ? c.kafka.brokers : [`${c.host}:${c.port}`];
    const tunnel = this.ep.tunnel;
    this.kafka = new Kafka({
      clientId: 'shelldeck',
      brokers: seeds,
      ssl: ssl ? (ssl as tls.ConnectionOptions) : false,
      sasl,
      connectionTimeout: 10000,
      requestTimeout: 30000,
      retry: { retries: 2, initialRetryTime: 300 },
      logLevel: logLevel.NOTHING,
      // Every broker address (seed or advertised) is dialled through its own
      // tunnel port when a jump chain is set. TLS keeps the real host as SNI.
      socketFactory: ({ host, port, ssl: s, onConnect }) => {
        const raw = new net.Socket();
        raw.setKeepAlive(true, 60000);
        // Each broker has its own name: check its certificate against the
        // address it advertised, not the seed host from the connection form.
        const perHost: tls.ConnectionOptions = { servername: net.isIP(host) ? undefined : host };
        if (c.tls?.verify === 'verify-full') perHost.checkServerIdentity = (_h, cert) => tls.checkServerIdentity(host, cert);
        const sock = s && Object.keys(s).length ? tls.connect({ ...s, ...perHost, socket: raw }, onConnect) : raw;
        if (sock === raw) raw.once('connect', onConnect);
        const dial = (h: string, p: number) => raw.connect(p, h);
        if (tunnel) tunnel.portFor(host, port).then((lp) => dial('127.0.0.1', lp), (e) => sock.destroy(e));
        else dial(host, port);
        return sock as net.Socket;
      },
    });
    this.admin = this.kafka.admin();
    try {
      await this.admin.connect();
      const d = await this.admin.describeCluster();
      this.version = `Kafka · ${d.brokers.length} Broker`;
    } catch (e) {
      this.close();
      throw new Error(kafkaError(e));
    }
  }

  async brokers(): Promise<{ clusterId: string; brokers: KBroker[] }> {
    const d = await this.admin.describeCluster();
    return {
      clusterId: d.clusterId,
      brokers: d.brokers.sort((a, b) => a.nodeId - b.nodeId).map((b) => ({ ...b, controller: b.nodeId === d.controller })),
    };
  }

  async topics(): Promise<KTopic[]> {
    const names = await this.admin.listTopics();
    if (!names.length) return [];
    const md = await this.admin.fetchTopicMetadata({ topics: names });
    return md.topics
      .map((t) => ({
        name: t.name,
        partitions: t.partitions.length,
        replicas: t.partitions[0]?.replicas.length ?? 0,
        internal: t.name.startsWith('__'),
        underReplicated: t.partitions.filter((p) => p.isr.length < p.replicas.length).length,
      }))
      .sort((a, b) => Number(a.internal) - Number(b.internal) || a.name.localeCompare(b.name));
  }

  async topicDetail(topic: string) {
    const [md, offs] = await Promise.all([this.admin.fetchTopicMetadata({ topics: [topic] }), this.admin.fetchTopicOffsets(topic)]);
    const t = md.topics[0];
    const off = new Map(offs.map((o) => [o.partition, o]));
    return {
      name: topic,
      partitions: t.partitions
        .sort((a, b) => a.partitionId - b.partitionId)
        .map((p) => ({ partition: p.partitionId, leader: p.leader, replicas: p.replicas, isr: p.isr, low: off.get(p.partitionId)?.low ?? '0', high: off.get(p.partitionId)?.high ?? '0' })),
    };
  }

  async groups(): Promise<KGroup[]> {
    const { groups } = await this.admin.listGroups();
    if (!groups.length) return [];
    const ids = groups.map((g) => g.groupId);
    const desc = await this.admin.describeGroups(ids);
    return desc.groups
      .map((g) => ({ groupId: g.groupId, state: g.state, members: g.members.length, protocolType: g.protocolType }))
      .sort((a, b) => a.groupId.localeCompare(b.groupId));
  }

  async groupDetail(groupId: string): Promise<KGroupDetail> {
    const [desc, committed] = await Promise.all([this.admin.describeGroups([groupId]), this.admin.fetchOffsets({ groupId })]);
    const g = desc.groups[0];
    const owner = new Map<string, string>();
    const members = g.members.map((m) => {
      let assignments: { topic: string; partitions: number[] }[] = [];
      try {
        const a = m.memberAssignment?.length ? AssignerProtocol.MemberAssignment.decode(m.memberAssignment) : null;
        assignments = a ? Object.entries(a.assignment).map(([topic, partitions]) => ({ topic, partitions: partitions as number[] })) : [];
      } catch {
        /* non-consumer protocol */
      }
      for (const a of assignments) for (const p of a.partitions) owner.set(`${a.topic}/${p}`, `${m.clientId} · ${m.clientHost.replace(/^\//, '')}`);
      return { memberId: m.memberId, clientId: m.clientId, host: m.clientHost.replace(/^\//, ''), assignments };
    });
    // Topics the group committed to, plus any it is assigned but hasn't committed yet.
    const topics = new Set(committed.filter((t) => t.partitions.some((p) => Number(p.offset) >= 0)).map((t) => t.topic));
    for (const m of members) for (const a of m.assignments) topics.add(a.topic);
    const rows: KLagRow[] = [];
    for (const topic of topics) {
      const ends = await this.admin.fetchTopicOffsets(topic);
      const com = committed.find((t) => t.topic === topic)?.partitions ?? [];
      for (const e of ends) {
        const o = com.find((p) => p.partition === e.partition)?.offset ?? '-1';
        const hi = Number(e.high);
        const base = Number(o) >= 0 ? Number(o) : Number(e.low);
        rows.push({ topic, partition: e.partition, offset: o, high: e.high, low: e.low, lag: Math.max(0, hi - base), consumer: owner.get(`${topic}/${e.partition}`) });
      }
    }
    rows.sort((a, b) => a.topic.localeCompare(b.topic) || a.partition - b.partition);
    return { groupId, state: g.state, members, rows, totalLag: rows.reduce((s, r) => s + r.lag, 0), at: Date.now() };
  }

  /** Read up to `limit` messages from one partition, ending at the high watermark (newest) or starting at `from`. */
  async browse(topic: string, partition: number, opts: { from?: string; limit: number }): Promise<{ messages: KMessage[]; low: string; high: string }> {
    const limit = Math.min(Math.max(1, opts.limit), 500);
    const offs = await this.admin.fetchTopicOffsets(topic);
    const o = offs.find((x) => x.partition === partition);
    if (!o) throw new Error(`分区 ${partition} 不存在`);
    const low = Number(o.low), high = Number(o.high);
    let start = opts.from !== undefined && opts.from !== '' ? Number(opts.from) : high - limit;
    if (!Number.isFinite(start)) throw new Error('起始 Offset 必须是数字');
    start = Math.max(low, Math.min(start, high));
    const out: KMessage[] = [];
    if (start >= high) return { messages: out, low: o.low, high: o.high };
    if (!this.cluster) {
      this.cluster = clusterFactory(this.kafka)({ allowAutoTopicCreation: false });
      await this.cluster.connect();
    }
    await this.cluster.addTargetTopic(topic);
    const leader = this.cluster.findLeaderForPartitions(topic, [partition]);
    const nodeId = Number(Object.keys(leader)[0]);
    const broker = await this.cluster.findBroker({ nodeId });
    let next = start;
    for (let round = 0; round < 20 && out.length < limit && next < high; round++) {
      const res = await broker.fetch({
        replicaId: -1, isolationLevel: 0, maxWaitTime: 500, minBytes: 1, maxBytes: 4 * 1024 * 1024,
        topics: [{ topic, partitions: [{ partition, fetchOffset: String(next), maxBytes: 2 * 1024 * 1024 }] }],
      });
      const msgs = (res.responses?.[0]?.partitions?.[0]?.messages ?? []) as any[];
      const fresh = msgs.filter((m) => Number(m.offset) >= next);
      if (!fresh.length) break;
      for (const m of fresh) {
        if (out.length >= limit) break;
        const k = bufText(m.key), v = bufText(m.value);
        const headers: Record<string, string> = {};
        for (const [hk, hv] of Object.entries(m.headers ?? {})) headers[hk] = Buffer.isBuffer(hv) ? hv.toString('utf8') : String(hv);
        out.push({ partition, offset: String(m.offset), timestamp: String(m.timestamp), key: k.text, value: v.text, headers, size: (m.value?.length ?? 0) + (m.key?.length ?? 0), truncated: k.cut || v.cut });
      }
      next = Number(fresh[fresh.length - 1].offset) + 1;
    }
    return { messages: out, low: o.low, high: o.high };
  }

  /** Computes what a reset would do without changing anything. */
  async resetPlan(groupId: string, topic: string, target: ResetTarget): Promise<ResetPlan[]> {
    const ends = await this.admin.fetchTopicOffsets(topic);
    const com = (await this.admin.fetchOffsets({ groupId, topics: [topic] }))[0]?.partitions ?? [];
    let to = new Map<number, string>();
    if (target.kind === 'earliest') for (const e of ends) to.set(e.partition, e.low);
    else if (target.kind === 'latest') for (const e of ends) to.set(e.partition, e.high);
    else if (target.kind === 'datetime') {
      const byTs = await this.admin.fetchTopicOffsetsByTimestamp(topic, target.ts);
      for (const e of ends) {
        const t = byTs.find((x) => x.partition === e.partition)?.offset;
        // -1 means no message at or after ts: the group would start at the end.
        to.set(e.partition, t === undefined || Number(t) < 0 ? e.high : t);
      }
    } else {
      const e = ends.find((x) => x.partition === target.partition);
      if (!e) throw new Error(`分区 ${target.partition} 不存在`);
      const n = Number(target.offset);
      if (!Number.isInteger(n) || n < Number(e.low) || n > Number(e.high)) throw new Error(`Offset 需在 ${e.low} ~ ${e.high} 之间`);
      to = new Map([[e.partition, String(n)]]);
    }
    return ends
      .filter((e) => to.has(e.partition))
      .sort((a, b) => a.partition - b.partition)
      .map((e) => {
        const from = com.find((p) => p.partition === e.partition)?.offset ?? '-1';
        const hi = Number(e.high);
        const fromN = Number(from) >= 0 ? Number(from) : Number(e.low);
        return { partition: e.partition, from, to: to.get(e.partition)!, lagBefore: hi - fromN, lagAfter: hi - Number(to.get(e.partition)) };
      });
  }

  async resetApply(groupId: string, topic: string, plan: ResetPlan[]) {
    const desc = await this.admin.describeGroups([groupId]);
    const st = desc.groups[0]?.state;
    if (st && st !== 'Empty' && st !== 'Dead') throw new Error(`消费组状态为 ${st}，还有在线成员。Kafka 只允许对空闲的消费组重置 Offset，请先停掉消费者`);
    try {
      await this.admin.setOffsets({ groupId, topic, partitions: plan.map((p) => ({ partition: p.partition, offset: p.to })) });
    } catch (e) {
      throw new Error(kafkaError(e));
    }
  }

  async produce(topic: string, msg: { key?: string; value: string; partition?: number; headers?: Record<string, string> }) {
    const p = this.kafka.producer({ allowAutoTopicCreation: false });
    await p.connect();
    try {
      const r = await p.send({ topic, messages: [{ key: msg.key || undefined, value: msg.value, partition: msg.partition, headers: msg.headers }] });
      return { partition: r[0].partition, offset: r[0].baseOffset ?? '' };
    } finally {
      await p.disconnect().catch(() => undefined);
    }
  }

  async createTopic(name: string, partitions: number, replicas: number, configs: Record<string, string> = {}) {
    if (!/^[a-zA-Z0-9._-]{1,249}$/.test(name)) throw new Error('Topic 名只能包含字母、数字、. _ -');
    checkConfigs(configs);
    const ok = await this.admin.createTopics({
      topics: [{ topic: name, numPartitions: partitions, replicationFactor: replicas, configEntries: Object.entries(configs).map(([n, v]) => ({ name: n, value: v })) }],
      waitForLeaders: true,
    });
    if (!ok) throw new Error('Topic 已存在');
  }

  async addPartitions(topic: string, count: number) {
    await this.admin.createPartitions({ topicPartitions: [{ topic, count }] });
  }

  async deleteTopic(topic: string) {
    await this.admin.deleteTopics({ topics: [topic], timeout: 15000 });
  }

  /**
   * Sets the given topic configs, keeping every other non-default config as it is.
   * Kafka's legacy AlterConfigs replaces the whole set, so current overrides are merged in.
   */
  async alterTopicConfig(topic: string, set: Record<string, string>, reset: string[] = []) {
    checkConfigs(set);
    const cur = await this.topicConfig(topic);
    const merged = new Map(cur.filter((c: any) => !c.isDefault && !c.sensitive && c.value != null).map((c: any) => [c.name, c.value as string]));
    for (const k of reset) merged.delete(k);
    for (const [k, v] of Object.entries(set)) merged.set(k, v);
    await this.admin.alterConfigs({ validateOnly: false, resources: [{ type: 2, name: topic, configEntries: [...merged].map(([name, value]) => ({ name, value })) }] });
  }

  /** Deletes every message currently in the topic, partition by partition, up to the high watermark. */
  async purgeTopic(topic: string) {
    const ends = await this.admin.fetchTopicOffsets(topic);
    const parts = ends.filter((e) => Number(e.high) > Number(e.low)).map((e) => ({ partition: e.partition, offset: e.high }));
    if (parts.length) await this.admin.deleteTopicRecords({ topic, partitions: parts });
    return ends.reduce((n, e) => n + (Number(e.high) - Number(e.low)), 0);
  }

  /** "Creating" a consumer group means committing a starting offset for it on one topic. */
  async createGroup(groupId: string, topic: string, from: 'earliest' | 'latest') {
    if (!/^[\w.\-]{1,249}$/.test(groupId)) throw new Error('消费组名只能包含字母、数字、. _ -');
    const { groups } = await this.admin.listGroups();
    if (groups.some((g) => g.groupId === groupId)) throw new Error(`消费组 ${groupId} 已存在`);
    const ends = await this.admin.fetchTopicOffsets(topic);
    await this.admin.setOffsets({ groupId, topic, partitions: ends.map((e) => ({ partition: e.partition, offset: from === 'earliest' ? e.low : e.high })) });
  }

  async deleteGroup(groupId: string) {
    const d = await this.admin.describeGroups([groupId]);
    const st = d.groups[0]?.state;
    if (st && st !== 'Empty' && st !== 'Dead') throw new Error(`消费组状态为 ${st}，还有在线成员，Kafka 不允许删除。请先停掉消费者`);
    const r = await this.admin.deleteGroups([groupId]);
    const err = (r as any[])[0]?.error;
    if (err) throw new Error(kafkaError(err));
  }

  async topicConfig(topic: string) {
    const r = await this.admin.describeConfigs({ resources: [{ type: 2, name: topic }], includeSynonyms: false });
    return (r.resources[0]?.configEntries ?? [])
      .map((e: any) => ({ name: e.configName, value: e.configValue, isDefault: e.isDefault, sensitive: e.isSensitive }))
      .sort((a: any, b: any) => Number(a.isDefault) - Number(b.isDefault) || a.name.localeCompare(b.name));
  }

  close() {
    this.cluster?.disconnect().catch(() => undefined);
    this.admin?.disconnect().catch(() => undefined);
    this.ep?.tunnel?.close();
  }
}
