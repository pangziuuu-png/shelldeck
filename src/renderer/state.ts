import { call } from './util';

export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos' | 'es' | 'zk';
/** Mirrors main/teamlock.ts TeamLink. */
export interface TeamLink {
  teamId: string; teamProjectId: string; base: number; synced: Record<string, string>; readOnly?: boolean; lastSyncAt?: number;
  teamName?: string;
  revoked?: { at: number; reason: 'removed' | 'archived' | 'deleted' };
  perms?: { write: boolean; upload: boolean; export: boolean };
}
export interface Project { id: string; name: string; owner: string; code: string; codeConfirmed: boolean; note?: string; createdAt?: number; team?: TeamLink }
export interface Env { id: string; projectId: string; name: string; kind: 'prod' | 'test' | 'dev'; syncKey?: string }
export interface TlsConfig { enabled: boolean; verify: 'none' | 'verify-ca' | 'verify-full'; caId?: string; certId?: string; keyId?: string }
export interface Conn {
  id: string; envId: string; name: string; type: ConnType; host: string; port: number;
  username?: string; authMethod?: 'password' | 'key'; keyId?: string; jumpChain: string[];
  readOnly: boolean; confirmDanger: boolean; owner: string; tls?: TlsConfig;
  redis?: { mode: 'standalone' | 'cluster'; nodes?: string[]; db?: number };
  kafka?: { sasl: 'none' | 'plain' | 'scram-sha-256' | 'scram-sha-512'; brokers?: string[] };
  nacos?: { contextPath?: string };
  es?: { auth: 'none' | 'basic' | 'apikey' };
  zk?: { servers?: string[]; chroot?: string };
  database?: string; createdAt: number; lastUsedAt?: number;
  group?: TreeGroup;
  syncKey?: string; localOnly?: boolean;
  /** Don't store the password; ask for it every time (main/types.ts). */
  askPassword?: boolean;
}
export type TreeGroup = 'server' | 'database' | 'cache' | 'middleware' | 'console' | 'other';
export const TREE_GROUPS: [TreeGroup, string][] = [['server', '服务器'], ['database', '数据库'], ['cache', '缓存'], ['middleware', '中间件'], ['console', '控制台'], ['other', '其他']];
export function autoGroup(type: ConnType): TreeGroup {
  return type === 'ssh' ? 'server' : type === 'mysql' || type === 'pg' ? 'database' : type === 'redis' ? 'cache' : type === 'kafka' || type === 'es' || type === 'zk' || type === 'nacos' ? 'middleware' : 'other';
}
export type CertKind = 'ssh-key' | 'ca' | 'client-cert' | 'client-key';
/** envId undefined = 「通用」. */
export interface Cert { id: string; name: string; kind: CertKind; subject?: string; notAfter?: string; envId?: string; syncKey?: string }
export interface ScanItem { name: string; path: string; status: 'ok' | 'needPass' | 'skip'; kind?: CertKind; subject?: string; notAfter?: string; note?: string; pairsWith?: string; duplicateOf?: string }
export interface Cmd { id: string; title: string; category: string; body: string; favorite: boolean; builtin: boolean }
export interface Hist { id: string; connId: string; kind: string; text: string; at: number; blocked?: boolean }
export interface Data { projects: Project[]; envs: Env[]; connections: Conn[]; certs: Cert[]; commands: Cmd[]; history: Hist[]; openTabs: string[] }

export const S = {
  data: null as unknown as Data,
  async reload() {
    const next = await call<Data>('data');
    // Open tabs hold the Conn object they were created with (`readonly conn`). Reusing the same
    // objects means an edit (host, port, name, 只读) reaches every open tab, instead of the tab
    // keeping the settings from when it opened (user report 2026-12-04).
    if (S.data) {
      const byId = new Map(S.data.connections.map((c) => [c.id, c]));
      next.connections = next.connections.map((c) => {
        const old = byId.get(c.id);
        if (!old) return c;
        // Drop keys the new copy no longer has (e.g. 不保存密码 switched off), then copy the new values in.
        for (const k of Object.keys(old)) if (!(k in c)) delete (old as any)[k];
        return Object.assign(old, c);
      });
    }
    S.data = next;
    for (const f of listeners) f();
  },
  conn(id: string) {
    return S.data.connections.find((c) => c.id === id);
  },
  envOf(c: Conn) {
    return S.data.envs.find((e) => e.id === c.envId);
  },
};

const listeners: (() => void)[] = [];
export function onChange(f: () => void) {
  listeners.push(f);
}

export const DEFAULT_PORT: Record<ConnType, number> = { ssh: 22, redis: 6379, mysql: 3306, pg: 5432, kafka: 9092, nacos: 8848, es: 9200, zk: 2181 };
