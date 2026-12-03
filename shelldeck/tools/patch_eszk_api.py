import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


T = "'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos'"
T2 = "'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos' | 'es' | 'zk'"
patch('src/main/types.ts', [
    (f"export type ConnType = {T};", f"export type ConnType = {T2};"),
    ("  nacos?: { contextPath?: string };\n",
     "  nacos?: { contextPath?: string };\n  es?: { auth: 'none' | 'basic' | 'apikey' };\n  zk?: { servers?: string[]; chroot?: string };\n"),
    ("kind: 'shell' | 'redis' | 'sql' | 'kafka' | 'nacos';", "kind: 'shell' | 'redis' | 'sql' | 'kafka' | 'nacos' | 'es' | 'zk';"),
])
patch('src/renderer/state.ts', [
    (f"export type ConnType = {T};", f"export type ConnType = {T2};"),
    ("  nacos?: { contextPath?: string };\n",
     "  nacos?: { contextPath?: string };\n  es?: { auth: 'none' | 'basic' | 'apikey' };\n  zk?: { servers?: string[]; chroot?: string };\n"),
    ("nacos: 8848 }", "nacos: 8848, es: 9200, zk: 2181 }"),
])

patch('src/main/api.ts', [
    ("import { NacosSession } from './drivers/nacos';",
     "import { NacosSession } from './drivers/nacos';\nimport { EsSession } from './drivers/es';\nimport { ZkSession } from './drivers/zk';\nimport { checkEs } from './esguard';"),
    ("type Session = RedisSession | SqlSession | ShellSession | KafkaSession | NacosSession;",
     "type Session = RedisSession | SqlSession | ShellSession | KafkaSession | NacosSession | EsSession | ZkSession;"),
    (": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession ? s.version : 'SSH';",
     ": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession || s instanceof EsSession || s instanceof ZkSession ? s.version : 'SSH';"),
    (": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession ? s.version : '';",
     ": s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession || s instanceof EsSession || s instanceof ZkSession ? s.version : '';"),
    ("    if (c.type === 'nacos') return new NacosSession(this.store, c);",
     "    if (c.type === 'nacos') return new NacosSession(this.store, c);\n    if (c.type === 'es') return new EsSession(this.store, c);\n    if (c.type === 'zk') return new ZkSession(this.store, c);"),
    ("  // ---- sql ----", '''  // ---- elasticsearch ----
  private guardLog(conn: Connection, kind: 'es' | 'zk', text: string, v: Verdict, confirmName?: string) {
    try {
      enforce(conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: conn.id, kind, text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: conn.id, kind, text });
  }
  esOverview(sid: string) {
    return this.session(sid, EsSession).overview();
  }
  esIndices(sid: string) {
    return this.session(sid, EsSession).indices();
  }
  esNodes(sid: string) {
    return this.session(sid, EsSession).nodes();
  }
  esShards(sid: string, index?: string) {
    return this.session(sid, EsSession).shards(index);
  }
  esMapping(sid: string, index: string) {
    return this.session(sid, EsSession).mapping(index);
  }
  esFields(sid: string, index: string) {
    return this.session(sid, EsSession).fields(index);
  }
  /** Console request. Classified here so read-only and confirmation can't be bypassed from the UI. */
  async esRequest(sid: string, method: string, path: string, body: string | undefined, confirmName?: string) {
    const s = this.session(sid, EsSession);
    if (!/^(GET|POST|PUT|DELETE|HEAD)$/i.test(method)) throw new Error('只支持 GET / POST / PUT / DELETE / HEAD');
    const v = checkEs(method, path, body);
    this.guardLog(s.conn, 'es', `${method.toUpperCase()} ${path}${body ? ' ' + body.slice(0, 2000) : ''}`, v, confirmName);
    return s.req(method, path, body);
  }

  // ---- zookeeper ----
  zkChildren(sid: string, path: string) {
    return this.session(sid, ZkSession).children(path);
  }
  zkGet(sid: string, path: string) {
    return this.session(sid, ZkSession).get(path);
  }
  zkSearch(sid: string, pattern: string) {
    return this.session(sid, ZkSession).search(pattern);
  }
  zkServers(sid: string) {
    return this.session(sid, ZkSession).servers();
  }
  zkFourLetter(sid: string, addr: string, cmd: string) {
    return this.session(sid, ZkSession).runFourLetter(addr, cmd);
  }
  zkCount(sid: string, path: string) {
    return this.session(sid, ZkSession).countTree(path);
  }
  async zkSet(sid: string, path: string, text: string, version: number, confirmName?: string) {
    const s = this.session(sid, ZkSession);
    const prod = this.store.data.envs.find((e) => e.id === s.conn.envId)?.kind === 'prod';
    this.guardLog(s.conn, 'zk', `set ${path} (v${version})`, { write: true, danger: prod, reason: '修改生产 ZK 节点，监听它的服务会立即收到变更' }, confirmName);
    return s.set(path, text, version);
  }
  async zkCreate(sid: string, path: string, text: string, ephemeral: boolean) {
    const s = this.session(sid, ZkSession);
    this.guardLog(s.conn, 'zk', `create ${ephemeral ? '-e ' : ''}${path}`, { write: true, danger: false, reason: '创建节点' });
    return s.create(path, text, ephemeral);
  }
  async zkDelete(sid: string, path: string, version: number, recursive: boolean, confirmName?: string) {
    const s = this.session(sid, ZkSession);
    this.guardLog(s.conn, 'zk', `${recursive ? 'deleteall' : 'delete'} ${path}`, { write: true, danger: true, reason: recursive ? '递归删除节点及全部子节点' : '删除节点' }, confirmName);
    return s.remove(path, version, recursive);
  }

  // ---- sql ----'''),
])
print('ok')
