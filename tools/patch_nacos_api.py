import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/main/types.ts', [
    ("export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka';",
     "export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos';"),
    ("  database?: string;\n  createdAt",
     "  nacos?: { contextPath?: string };\n  database?: string;\n  createdAt"),
    ("kind: 'shell' | 'redis' | 'sql' | 'kafka';", "kind: 'shell' | 'redis' | 'sql' | 'kafka' | 'nacos';"),
])
patch('src/renderer/state.ts', [
    ("export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka';",
     "export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos';"),
    ("  database?: string; createdAt", "  nacos?: { contextPath?: string };\n  database?: string; createdAt"),
    ("kafka: 9092 }", "kafka: 9092, nacos: 8848 }"),
])

patch('src/main/api.ts', [
    ("import { KafkaSession, ResetTarget, ResetPlan } from './drivers/kafka';",
     "import { KafkaSession, ResetTarget, ResetPlan } from './drivers/kafka';\nimport { NacosSession } from './drivers/nacos';\nimport { checkFormat, lineDiff, diffStats } from './cfgcheck';"),
    ("type Session = RedisSession | SqlSession | ShellSession | KafkaSession;",
     "type Session = RedisSession | SqlSession | ShellSession | KafkaSession | NacosSession;"),
    (": s instanceof SqlSession || s instanceof KafkaSession ? s.version : 'SSH';",
     ": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession ? s.version : 'SSH';"),
    (": s instanceof SqlSession || s instanceof KafkaSession ? s.version : '';",
     ": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession ? s.version : '';"),
    ("    if (c.type === 'kafka') return new KafkaSession(this.store, c);",
     "    if (c.type === 'kafka') return new KafkaSession(this.store, c);\n    if (c.type === 'nacos') return new NacosSession(this.store, c);"),
    ("  // ---- sql ----", '''  // ---- nacos ----
  private nacosGuard(s: NacosSession, text: string, v: Verdict, confirmName?: string) {
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'nacos', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'nacos', text });
  }
  /** Danger when the connection is in a prod environment: publishing there changes live services. */
  private nacosIsProd(s: NacosSession) {
    return this.store.data.envs.find((e) => e.id === s.conn.envId)?.kind === 'prod';
  }
  ncNamespaces(sid: string) {
    return this.session(sid, NacosSession).namespaces();
  }
  ncNodes(sid: string) {
    return this.session(sid, NacosSession).nodes();
  }
  ncConfigs(sid: string, ns: string, opts: { dataId?: string; group?: string; page?: number; size?: number }) {
    return this.session(sid, NacosSession).configs(ns, opts);
  }
  ncConfig(sid: string, ns: string, group: string, dataId: string) {
    return this.session(sid, NacosSession).config(ns, group, dataId);
  }
  ncHistory(sid: string, ns: string, group: string, dataId: string) {
    return this.session(sid, NacosSession).history(ns, group, dataId);
  }
  ncHistoryDetail(sid: string, ns: string, group: string, dataId: string, nid: string) {
    return this.session(sid, NacosSession).historyDetail(ns, group, dataId, nid);
  }
  ncListeners(sid: string, ns: string, group: string, dataId: string) {
    return this.session(sid, NacosSession).listeners(ns, group, dataId);
  }
  ncServices(sid: string, ns: string, group?: string) {
    return this.session(sid, NacosSession).services(ns, group);
  }
  ncInstances(sid: string, ns: string, group: string, service: string) {
    return this.session(sid, NacosSession).instances(ns, group, service);
  }
  /** Compare two config texts; used for publish preview, history and cross-environment diff. */
  cfgDiff(a: string, b: string) {
    const ops = lineDiff(a, b);
    return { ops, ...diffStats(ops) };
  }
  cfgCheck(type: string, text: string) {
    return checkFormat(type, text);
  }
  /** Reads the same config from another Nacos session (another environment) for comparison. */
  async ncCompare(sid: string, ns: string, group: string, dataId: string, otherSid: string, otherNs: string) {
    const [a, b] = await Promise.all([
      this.session(sid, NacosSession).config(ns, group, dataId),
      this.session(otherSid, NacosSession).config(otherNs, group, dataId),
    ]);
    const ops = lineDiff(a?.content ?? '', b?.content ?? '');
    return { left: a, right: b, ops, ...diffStats(ops) };
  }
  async ncPublish(sid: string, ns: string, group: string, dataId: string, content: string, type: string, casMd5: string | undefined, confirmName?: string) {
    const s = this.session(sid, NacosSession);
    const chk = checkFormat(type, content);
    if (!chk.ok) throw new Error(`未发布：${chk.message}`);
    this.nacosGuard(s, `publish ${ns || 'public'}/${group}/${dataId}`,
      { write: true, danger: this.nacosIsProd(s), reason: '发布到生产环境，监听该配置的服务会立即生效' }, confirmName);
    await s.publish(ns, group, dataId, content, type, casMd5);
    return s.config(ns, group, dataId);
  }
  async ncRollback(sid: string, ns: string, group: string, dataId: string, nid: string, casMd5: string | undefined, confirmName?: string) {
    const s = this.session(sid, NacosSession);
    const content = await s.historyDetail(ns, group, dataId, nid);
    const cur = await s.config(ns, group, dataId);
    this.nacosGuard(s, `rollback ${ns || 'public'}/${group}/${dataId} to #${nid}`,
      { write: true, danger: this.nacosIsProd(s), reason: '回滚生产配置，监听该配置的服务会立即生效' }, confirmName);
    await s.publish(ns, group, dataId, content, cur?.type ?? 'text', casMd5);
    return s.config(ns, group, dataId);
  }
  async ncDelete(sid: string, ns: string, group: string, dataId: string, confirmName?: string) {
    const s = this.session(sid, NacosSession);
    this.nacosGuard(s, `delete ${ns || 'public'}/${group}/${dataId}`, { write: true, danger: true, reason: '删除配置，依赖它的服务重启后会读不到' }, confirmName);
    return s.remove(ns, group, dataId);
  }
  async ncInstanceEnabled(sid: string, ns: string, group: string, service: string, ip: string, port: number, enabled: boolean, ephemeral: boolean, cluster: string, confirmName?: string) {
    const s = this.session(sid, NacosSession);
    this.nacosGuard(s, `${enabled ? 'online' : 'offline'} ${service} ${ip}:${port}`,
      { write: true, danger: !enabled && this.nacosIsProd(s), reason: '下线生产实例，调用方将不再路由到它' }, confirmName);
    return s.setInstanceEnabled(ns, group, service, ip, port, enabled, ephemeral, cluster);
  }

  // ---- sql ----'''),
])
print('ok')
