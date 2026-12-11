export type ConnType = 'ssh' | 'redis' | 'mysql' | 'pg' | 'kafka' | 'nacos' | 'es' | 'zk';
export type EnvKind = 'prod' | 'test' | 'dev';
export type Ownership = 'personal' | 'shared';

export interface Project {
  id: string;
  name: string;
  owner: Ownership;
  /** Unique, fixed identity (team sync, pack import). See main/projcode.ts. */
  code: string;
  /** False for codes auto-filled on upgrade until the user confirms them (they can still be edited). */
  codeConfirmed: boolean;
  /**
   * Project lock (projectlock.ts): the project has its own password. Its secrets are encrypted with
   * it inside the vault; this flag only tells the UI to show 🔒 (the secrets are the real lock).
   */
  lock?: { autoMin: number };
  note?: string;
  createdAt?: number;
  /** Set when the project is shared with / downloaded from a team (see main/teamitems.ts, teamlock.ts). */
  team?: {
    teamId: string; teamProjectId: string; base: number; synced: Record<string, string>; readOnly?: boolean; lastSyncAt?: number;
    teamName?: string;
    revoked?: { at: number; reason: 'removed' | 'archived' | 'deleted' };
    perms?: { write: boolean; upload: boolean; export: boolean };
  };
}

export interface Environment {
  id: string;
  projectId: string;
  name: string;
  kind: EnvKind;
  /** Stable id shared across team members' machines. */
  syncKey?: string;
}

/** Non-secret connection settings. Secrets live in the vault keyed by connection id. */
export interface Connection {
  id: string;
  envId: string;
  name: string;
  type: ConnType;
  host: string;
  port: number;
  username?: string;
  /** SSH: 'password' | 'key'. */
  authMethod?: 'password' | 'key';
  /** Cert-store id of an SSH private key. */
  keyId?: string;
  /** Ordered list of SSH connection ids to hop through before reaching host. */
  jumpChain: string[];
  readOnly: boolean;
  confirmDanger: boolean;
  owner: Ownership;
  tls?: TlsConfig;
  redis?: { mode: 'standalone' | 'cluster'; nodes?: string[]; db?: number };
  kafka?: { sasl: 'none' | 'plain' | 'scram-sha-256' | 'scram-sha-512'; brokers?: string[] };
  nacos?: { contextPath?: string };
  es?: { auth: 'none' | 'basic' | 'apikey' };
  zk?: { servers?: string[]; chroot?: string };
  database?: string;
  createdAt: number;
  lastUsedAt?: number;
  /** Tree group override set by dragging; undefined = automatic by type. */
  group?: TreeGroup;
  /** Stable id shared across team members' machines. */
  syncKey?: string;
  /** Never upload to the team (stays on this machine). */
  localOnly?: boolean;
  /**
   * Don't store the password: ask for it every time the connection is opened (shared computers).
   * It's kept in memory only while a session of this connection is open (store.sessionSecret).
   */
  askPassword?: boolean;
}

export interface TlsConfig {
  enabled: boolean;
  /** verify-ca: check chain only; verify-full: chain + hostname; none: skip (test only). */
  verify: 'none' | 'verify-ca' | 'verify-full';
  caId?: string;
  certId?: string;
  keyId?: string;
}

export type CertKind = 'ssh-key' | 'ca' | 'client-cert' | 'client-key';

/** A middleware web console template, e.g. Nacos on 8848 at /nacos. */
export interface ConsoleTemplate {
  /** Stable id: built-ins use a slug ('nacos'); user-created ones get 'u-…'. */
  key: string;
  name: string;
  port: number;
  /** Path after the port, starting with '/', or ''. */
  path: string;
  /** Short badge text, e.g. 'NA'. */
  abbr?: string;
  scheme?: 'http' | 'https';
}

/** One web console in one environment. */
export interface ConsoleEntry {
  id: string;
  envId: string;
  name: string;
  /** URL template; {ip} is replaced with the host of the env's SSH connection. */
  url: string;
  /** SSH connection that supplies {ip}; default = the env's first SSH connection. */
  ipFrom?: string;
  /** Plain-text note (stored unencrypted), e.g. a test account hint. */
  note?: string;
  abbr?: string;
  /** Open through an SSH port forward (for networks that need a jump host). */
  viaJump?: boolean;
  /** Tree group override; undefined = automatic ('console'). */
  group?: TreeGroup;
  /** Stable id shared across team members' machines. */
  syncKey?: string;
}

/** Groups in the project tree. Automatic by type unless the user dragged an item elsewhere. */
export type TreeGroup = 'server' | 'database' | 'cache' | 'middleware' | 'console' | 'other';
export const TREE_GROUPS: TreeGroup[] = ['server', 'database', 'cache', 'middleware', 'console', 'other'];

/** The automatic group for a connection type. */
export function autoGroup(type: ConnType): TreeGroup {
  switch (type) {
    case 'ssh': return 'server';
    case 'mysql': case 'pg': return 'database';
    case 'redis': return 'cache';
    case 'kafka': case 'es': case 'zk': case 'nacos': return 'middleware';
    default: return 'other';
  }
}

export interface CertMeta {
  id: string;
  name: string;
  kind: CertKind;
  subject?: string;
  notAfter?: string;
  owner: Ownership;
  createdAt: number;
  /** Environment the cert belongs to; undefined = 「通用」 (shared everywhere). */
  envId?: string;
  /** sha256 of the normalized PEM, used to spot duplicates on import. */
  fingerprint?: string;
  /** Stable id shared across team members' machines. */
  syncKey?: string;
}

export interface CommandItem {
  id: string;
  title: string;
  category: 'linux' | 'tcpdump' | 'docker' | 'k8s' | 'k3s' | 'redis' | 'sql' | 'kafka' | 'es' | 'zk' | 'nacos';
  body: string;
  favorite: boolean;
  builtin: boolean;
  owner: Ownership;
}

export interface HistoryItem {
  id: string;
  connId: string;
  kind: 'shell' | 'redis' | 'sql' | 'kafka' | 'nacos' | 'es' | 'zk';
  text: string;
  at: number;
  blocked?: boolean;
}

export interface AppData {
  version: 1;
  projects: Project[];
  envs: Environment[];
  connections: Connection[];
  certs: CertMeta[];
  commands: CommandItem[];
  history: HistoryItem[];
  openTabs: string[];
  /** Last folder a project pack was exported to. */
  lastExportDir?: string;
  /** Web consoles per environment (Nacos, PowerJob…), with {ip} filled from the env's SSH. */
  consoles?: ConsoleEntry[];
  /**
   * The user's console templates. Undefined = never touched, use the built-in list.
   * Once edited (port change, delete, add) this holds the whole list and the built-ins are no longer consulted.
   */
  consoleTemplates?: ConsoleTemplate[];
  /** LAN transfer: receiver port, save folder, last target, recent received items. */
  lanPort?: number;
  lanSaveDir?: string;
  lanLastTarget?: { ip: string; port: number };
  lanReceived?: { name: string; first: string; from: string; total: number; at: number; kind: 'files' | 'pack' }[];
  /**
   * SSH host keys seen so far, like OpenSSH known_hosts: "host:port" → SHA256 fingerprint (base64,
   * no padding) and when it was first trusted. A changed key refuses the connection.
   */
  knownHosts?: Record<string, { fp: string; alg: string; at: number }>;
}

/** Encrypted on disk. */
export interface Vault {
  passwords: Record<string, string>;
  passphrases: Record<string, string>;
  certs: Record<string, string>;
  /**
   * Project lock (projectlock.ts): projectId -> that project's secrets, encrypted with the project
   * password (base64 of crypto.encrypt). Present only for projects that have a lock.
   */
  locked?: Record<string, string>;
  /** 备忘录 (notes.ts). In the vault, not data.json: notes tend to hold hosts, accounts and commands. */
  notes?: Note[];
}

/**
 * 备忘录 entry. kind 'issue' = 问题记录 (has a status), 'solution' = 解决方案 (no status).
 * projectId / envId / connId are optional links; body is Markdown.
 */
export interface Note {
  id: string;
  kind: 'issue' | 'solution';
  title: string;
  body: string;
  tags: string[];
  status?: 'open' | 'solved';
  projectId?: string;
  envId?: string;
  connId?: string;
  pinned?: boolean;
  createdAt: number;
  updatedAt: number;
  solvedAt?: number;
}
