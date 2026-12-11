import { ProjectSecretLocked, NeedPassword } from './projectlock';
import { randomUUID } from 'node:crypto';
import { Store } from './store';
import { Connection, CertKind, CommandItem, ConsoleEntry, ConsoleTemplate, Environment, Project, Vault, TreeGroup, TREE_GROUPS } from './types';
import { checkRedis, checkSql, checkShell, tokenizeRedis, Verdict } from './guard';
import { inspectPem, fingerprintPem, scanCertFiles, ScanItem } from './certs';
import { planExport, buildPack, sealPack, openPack, previewImport, applyPack, ExportOpts, ApplyChoice, Pack } from './pack';
import { Receiver, Sender, DEFAULT_PORT, localAddresses, expandPaths } from './lan';
import { MONITOR_SCRIPT, parseSample, findings, RawCounters, Thresholds, DEFAULT_THRESHOLDS } from './monitor';
import { LIST_SCRIPT as JD_LIST_SCRIPT, parseProcList, buildSteps, explainFailure, JavaProc, CollectItem } from './javacollect';
import {
  checkHost, parsePorts, parseRemotePorts, parseRemoteDns, parseListen, parsePing, remotePortScript,
  remotePingScript, remoteListenScript, remoteDnsScript, portName,
} from './netprobe';
import { pingOnce, probePorts, resolveHost, localListen } from './net';
import { editBlock, useBlock, linkOf, projectOfEnv, projectOfConn } from './teamlock';
import { ApiRequest, ApiVar, HistoryEntry, Built, build, cleanRequest, fromCurl, toCurl, prettyJson, historySnapshot, runExtract, WRITE_METHODS, HISTORY_LIMIT, RESPONSE_SHOW_LIMIT } from './apiclient';
import { httpSend, isNetworkError, HttpResult } from './httpsend';
import { resolveBody } from './httpbody';
import { upsertNote, queryNotes, tagCounts, pruneLinks, noteFromSelection, type NoteInput, type NoteQuery } from './notes';
import { connectChain, resolveJumps, Tunnel, forgetHostKey } from './ssh';
import {
  BUILTIN_TEMPLATES, templates as consoleTemplates, saveTemplate as saveConsoleTemplate, deleteTemplate as deleteConsoleTemplate,
  resetTemplates as resetConsoleTemplates, resolve as resolveConsole, saveEntry as saveConsole, deleteEntry as deleteConsole,
  siblingEntries as siblingConsoles, saveEntryEverywhere as saveConsoleEverywhere,
  pruneEntries as pruneConsoles, probe as probeConsole, ipSource as ipSourceOf,
} from './consoles';
import fs from 'node:fs';
import os from 'node:os';
import { RedisSession } from './drivers/redis';
import { SqlSession } from './drivers/sql';
import { buildUpdates, buildInsert, buildDeleteRows, ColInfo, RowEdit, quoteIdent, qualified } from './drivers/sqlmeta';
import { buildCreateTable, buildAlterTable, TableSpec, MYSQL_TYPES, PG_TYPES } from './drivers/ddl';
import { ShellSession } from './drivers/shell';
import { KafkaSession, ResetTarget, ResetPlan } from './drivers/kafka';
import { NacosSession } from './drivers/nacos';
import { EsSession } from './drivers/es';
import { ZkSession } from './drivers/zk';
import { checkEs } from './esguard';
import { checkFormat, lineDiff, diffStats } from './cfgcheck';
import { Forwards, ForwardRule, suggestPort, portFree } from './forwards';
import { ZmodemBridge, ZPrompt } from './zmodem';
import { SessionLog } from './sessionlog';
import { RemoteEdits } from './remoteedit';
import { scanXshell, defaultXshellDirs, XshSession } from './xshell';
import { codeProblem, normalizeCode, suggestCode } from './projcode';
import path from 'node:path';

type Session = RedisSession | SqlSession | ShellSession | KafkaSession | NacosSession | EsSession | ZkSession;

export class GuardBlocked extends Error {
  constructor(readonly verdict: Verdict, readonly readOnly: boolean) {
    super(readOnly ? `只读连接，已拦截：${verdict.reason}` : `危险操作需要确认：${verdict.reason}`);
  }
}

/**
 * Enforces read-only and danger confirmation. `confirmName` must equal the
 * connection name for a danger command to pass; this check lives in the main
 * process so a UI bug can't bypass it.
 */
export function enforce(conn: Connection, v: Verdict, confirmName?: string) {
  if (conn.readOnly && v.write) throw new GuardBlocked(v, true);
  if (v.danger && conn.confirmDanger && confirmName !== conn.name) throw new GuardBlocked(v, false);
}

export class Api {
  private sessions = new Map<string, Session>();

  private forwards: Forwards;
  /** Native file dialogs, injected by main.ts so rz/sz paths are chosen by the user, not the renderer. */
  dialogs?: {
    openFiles(): Promise<string[]>;
    saveFile(name: string): Promise<string | null>;
    /** Folder picker (no file name to type); returns the chosen folder. */
    pickDir?(title: string, defaultPath?: string): Promise<string | null>;
    /** Open dialog for a project pack. */
    openPack?(): Promise<string | null>;
    /** Reveal a file in the OS file manager. */
    showItem?(file: string): void;
    /** Multi-select file picker. */
    pickFiles?(title: string): Promise<string[]>;
  };
  /** Opens a local file with the OS default app; injected by main.ts (Electron shell). */
  openPath: (p: string) => Promise<void> = async () => undefined;
  private edits: RemoteEdits;

  constructor(readonly store: Store, private emit: (channel: string, ...args: unknown[]) => void) {
    this.forwards = new Forwards(store);
    this.edits = new RemoteEdits({
      download: (sid, remote, local) => this.session(sid, ShellSession).download(remote, local, () => undefined),
      upload: (sid, local, remote) => {
        const s = this.sessions.get(sid);
        if (!(s instanceof ShellSession)) throw new Error('会话已断开，修改未上传。重新连接后请重新打开文件');
        if (s.conn.readOnly) throw new Error('只读连接，修改未上传');
        return s.replaceFile(local, remote);
      },
      openInEditor: (local) => this.openPath(local),
      notify: (ev) => this.emit('edit:event', ev),
    });
  }

  // ---- vault ----
  state() {
    return { hasVault: this.store.hasVault, unlocked: this.store.unlocked, dir: this.store.dir };
  }
  unlock(password: string) {
    this.store.unlock(password);
    // Forwards marked "auto start" come up once the vault (and their SSH keys) are available.
    this.forwards.autoStart().catch(() => undefined);
    return this.state();
  }
  lock() {
    for (const id of [...this.sessions.keys()]) this.closeSession(id);
    this.forwards.stopAll();
    // A locked app must not keep accepting files.
    this.receiver.stop('已锁定，停止接收');
    this.sender?.cancel();
    this.store.lock();
    return this.state();
  }
  /**
   * Everything the UI shows. A locked project (projectlock.ts) is sent with its name and code only:
   * its connections, consoles, certificates, history and API requests stay in the main process, so
   * no page (tree, search, home, history, cert center) can list them until it's unlocked.
   */
  data() {
    const d = this.store.data;
    const locked = new Set(d.projects.filter((p) => this.store.projectLocked(p.id)).map((p) => p.id));
    if (!locked.size) return d;
    const envs = new Set(d.envs.filter((e) => locked.has(e.projectId)).map((e) => e.id));
    const conns = new Set(d.connections.filter((c) => envs.has(c.envId)).map((c) => c.id));
    return {
      ...d,
      envs: d.envs.filter((e) => !envs.has(e.id)),
      connections: d.connections.filter((c) => !conns.has(c.id)),
      certs: d.certs.filter((c) => !c.envId || !envs.has(c.envId)),
      consoles: (d.consoles ?? []).filter((c) => !envs.has(c.envId)),
      history: d.history.filter((h) => !conns.has(h.connId)),
      apiRequests: (d as any).apiRequests?.filter?.((r: any) => !locked.has(r.projectId)) ?? (d as any).apiRequests,
    };
  }

  // ---- projects / envs ----
  /** Suggested code for a new project name (renderer shows it pre-filled). */
  suggestProjectCode(name: string) {
    return suggestCode(name, this.store.data.projects.map((p) => p.code));
  }
  /** null if `code` is usable for project `selfId` (or a new project), else the reason. */
  checkProjectCode(code: string, selfId?: string): string | null {
    const c = normalizeCode(code);
    const bad = codeProblem(c);
    if (bad) return bad;
    const other = this.store.data.projects.find((p) => p.id !== selfId && p.code === c);
    return other ? `本机已有项目「${other.name}」用了这个编号` : null;
  }
  /**
   * Create (no id) or update a project. Name and note can always change; the code only while it is
   * still unconfirmed (auto-filled on upgrade). A new project's code is confirmed on creation.
   */
  saveProject(p: Partial<Project> & { name: string }) {
    const d = this.store.data;
    const name = p.name.trim();
    if (!name) throw new Error('请填写项目名称');
    if (p.id) {
      const cur = d.projects.find((x) => x.id === p.id);
      if (!cur) throw new Error('项目不存在');
      this.editable(cur);
      cur.name = name;
      if (p.note !== undefined) cur.note = p.note.trim() || undefined;
      if (p.code !== undefined && normalizeCode(p.code) !== cur.code) {
        if (cur.codeConfirmed) throw new Error('项目编号建好后不能改');
        const bad = this.checkProjectCode(p.code, cur.id);
        if (bad) throw new Error(bad);
        cur.code = normalizeCode(p.code);
      }
    } else {
      // The UI always sends a code; programmatic callers (tests, imports) may omit it and get a suggestion.
      const code = normalizeCode(p.code ?? suggestCode(name, d.projects.map((x) => x.code), new Date(), false));
      const bad = this.checkProjectCode(code);
      if (bad) throw new Error(bad);
      const id = randomUUID();
      d.projects.push({ id, name, owner: 'personal', code, codeConfirmed: true, note: p.note?.trim() || undefined, createdAt: Date.now() });
      for (const [name, kind] of [['生产', 'prod'], ['测试', 'test'], ['开发', 'dev']] as const) {
        d.envs.push({ id: randomUUID(), projectId: id, name, kind });
      }
    }
    this.store.save();
    return d;
  }
  /**
   * Confirm codes for upgraded projects in one go: {projectId: code}. All-or-nothing: every code must be
   * valid and unique among all projects (including the others in this batch), else nothing changes.
   */
  confirmProjectCodes(codes: Record<string, string>) {
    const d = this.store.data;
    const next = new Map(d.projects.map((p) => [p.id, p.code]));
    for (const [id, raw] of Object.entries(codes)) {
      const p = d.projects.find((x) => x.id === id);
      if (!p) throw new Error('项目不存在');
      const c = normalizeCode(raw);
      if (p.codeConfirmed && c !== p.code) throw new Error(`「${p.name}」的编号已经确认，不能改`);
      const bad = codeProblem(c);
      if (bad) throw new Error(`「${p.name}」：${bad}`);
      next.set(id, c);
    }
    const seen = new Map<string, string>();
    for (const [id, c] of next) {
      const other = seen.get(c);
      if (other) throw new Error(`「${d.projects.find((p) => p.id === other)!.name}」和「${d.projects.find((p) => p.id === id)!.name}」的编号重复：${c}`);
      seen.set(c, id);
    }
    for (const id of Object.keys(codes)) { const p = d.projects.find((x) => x.id === id)!; p.code = next.get(id)!; p.codeConfirmed = true; }
    this.store.save();
    return d;
  }
  deleteProject(id: string) {
    const d = this.store.data;
    const envIds = new Set(d.envs.filter((e) => e.projectId === id).map((e) => e.id));
    // Deleting the whole project is always allowed, also for a read-only or revoked team project:
    // that's the way to get it off this machine. Jump links inside the project go first, so one
    // connection being another's jump host can't stop the delete half-way.
    const inProject = d.connections.filter((c) => envIds.has(c.envId));
    const ids = new Set(inProject.map((c) => c.id));
    for (const c of inProject) c.jumpChain = c.jumpChain.filter((j) => !ids.has(j));
    for (const c of inProject) this.removeConnection(c.id);
    // Certificates are kept (they may be reused); they fall back to 通用.
    for (const c of d.certs) if (c.envId && envIds.has(c.envId)) c.envId = undefined;
    d.envs = d.envs.filter((e) => e.projectId !== id);
    pruneConsoles(d);
    d.projects = d.projects.filter((p) => p.id !== id);
    this.store.dropProjectLock(id);
    this.store.save();
    return d;
  }
  /**
   * Move a connection or console in the tree: to another group in the same environment,
   * to another environment, or to another project's environment.
   * Moving a connection into a production environment turns read-only on (same rule as creating one there);
   * moving out never turns it off silently — the user changes that in the connection editor.
   */
  moveItem(o: { kind: 'conn' | 'console'; id: string; envId: string; group?: TreeGroup | null }) {
    const d = this.store.data;
    const env = d.envs.find((e) => e.id === o.envId);
    if (!env) throw new Error('目标环境不存在');
    if (o.group !== undefined && o.group !== null && !TREE_GROUPS.includes(o.group)) throw new Error('分组不对');
    this.editable(projectOfEnv(d, env.id));
    const from = o.kind === 'console' ? (d.consoles ?? []).find((x) => x.id === o.id)?.envId : d.connections.find((x) => x.id === o.id)?.envId;
    this.editable(projectOfEnv(d, from));
    if (o.kind === 'console') {
      const c = (d.consoles ?? []).find((x) => x.id === o.id);
      if (!c) throw new Error('控制台不存在');
      if (c.envId !== env.id) {
        // ipFrom pointed at an SSH in the old env; the new env supplies its own.
        c.ipFrom = undefined;
        c.envId = env.id;
      }
      c.group = o.group === undefined ? c.group : o.group ?? undefined;
      this.store.save();
      return { readOnlyOn: false };
    }
    const c = d.connections.find((x) => x.id === o.id);
    if (!c) throw new Error('连接不存在');
    let readOnlyOn = false;
    if (c.envId !== env.id) {
      c.envId = env.id;
      if (env.kind === 'prod' && !c.readOnly) { c.readOnly = true; readOnlyOn = true; }
      // Consoles that took {ip} from this SSH now fall back to their own env's first SSH.
      for (const x of d.consoles ?? []) if (x.ipFrom === c.id && x.envId !== env.id) x.ipFrom = undefined;
    }
    c.group = o.group === undefined ? c.group : o.group ?? undefined;
    this.store.save();
    return { readOnlyOn };
  }
  saveEnv(e: Environment) {
    const d = this.store.data;
    this.editable(d.projects.find((p) => p.id === e.projectId));
    const cur = d.envs.find((x) => x.id === e.id);
    if (cur) Object.assign(cur, e);
    else d.envs.push({ ...e, id: randomUUID() });
    this.store.save();
    return d;
  }

  // ---- connections ----
  saveConnection(c: Connection, password?: string) {
    const d = this.store.data;
    const isNew = !c.id;
    const conn: Connection = { ...c, id: c.id || randomUUID(), createdAt: c.createdAt || Date.now() };
    if (conn.jumpChain.includes(conn.id)) throw new Error('跳板不能包含自身');
    const env = d.envs.find((e) => e.id === conn.envId);
    if (!env) throw new Error('环境不存在');
    this.editable(projectOfEnv(d, env.id));
    if (!isNew) this.editable(projectOfConn(d, conn.id));
    if (isNew && env.kind === 'prod') conn.readOnly = conn.readOnly ?? true;
    if (isNew) d.connections.push(conn);
    else Object.assign(d.connections.find((x) => x.id === conn.id)!, conn);
    if (conn.askPassword) this.store.setSecret('passwords', conn.id, undefined);
    else if (password !== undefined) this.store.setSecret('passwords', conn.id, password);
    this.store.save();
    return conn;
  }
  hasPassword(id: string) {
    try { return !!this.store.getSecret('passwords', id); } catch (e) { if (e instanceof ProjectSecretLocked) return false; throw e; }
  }

  // ---- 每次连接时输入密码 ----
  /** One-time password: used for this connection's sessions, never saved, dropped on close. */
  private oneTimeFor(c: Connection, pw: string | undefined) {
    if (!c.askPassword) return;
    if (pw === undefined) {
      // Another open session of the same connection already holds it (duplicate tab, split, SFTP).
      if (this.store.getSecret('passwords', c.id) !== undefined && this.oneTimeRefs.get(c.id)) { this.oneTimeRefs.set(c.id, this.oneTimeRefs.get(c.id)! + 1); return; }
      throw new NeedPassword(c.name);
    }
    this.store.setOneTime(c.id, pw);
    this.oneTimeRefs.set(c.id, (this.oneTimeRefs.get(c.id) ?? 0) + 1);
  }
  private oneTimeRefs = new Map<string, number>();
  private forgetOneTime(connId: string | undefined) {
    if (!connId || !this.oneTimeRefs.has(connId)) return;
    const n = this.oneTimeRefs.get(connId)! - 1;
    if (n > 0) { this.oneTimeRefs.set(connId, n); return; }
    this.oneTimeRefs.delete(connId);
    this.store.setOneTime(connId, undefined);
  }

  // ---- 项目锁 ----
  projectLockState() {
    const d = this.store.data;
    return Object.fromEntries(d.projects.filter((p) => this.store.hasProjectLock(p.id)).map((p) => [p.id, { locked: this.store.projectLocked(p.id), autoMin: p.lock?.autoMin ?? 10 }]));
  }
  setProjectLock(projectId: string, password: string, autoMin = 10) {
    const p = this.store.data.projects.find((x) => x.id === projectId);
    if (!p) throw new Error('项目不存在');
    this.editable(p);
    this.store.setProjectLock(projectId, password);
    p.lock = { autoMin: Math.max(1, Math.min(240, Number(autoMin) || 10)) };
    this.store.save();
    return this.projectLockState();
  }
  unlockProject(projectId: string, password: string) {
    this.store.unlockProject(projectId, password);
    return this.projectLockState();
  }
  /** Lock now: close every session of the project first, so nothing keeps using its secrets. */
  lockProject(projectId: string) {
    const d = this.store.data;
    const envIds = new Set(d.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
    for (const [sid, s] of [...this.sessions]) {
      const c = (s as unknown as { conn?: Connection }).conn;
      if (c && envIds.has(c.envId)) this.closeSession(sid);
    }
    for (const f of this.forwards.list().rules) {
      if (f.via.some((id) => envIds.has(d.connections.find((c) => c.id === id)?.envId ?? ''))) this.forwards.stop(f.id);
    }
    this.store.lockProject(projectId);
    return this.projectLockState();
  }
  removeProjectLock(projectId: string, password: string) {
    const p = this.store.data.projects.find((x) => x.id === projectId);
    if (!p) throw new Error('项目不存在');
    this.store.removeProjectLock(projectId, password);
    delete p.lock;
    this.store.save();
    return this.projectLockState();
  }
  deleteConnection(id: string) {
    this.editable(projectOfConn(this.store.data, id));
    return this.removeConnection(id);
  }
  /** Unguarded removal, for deleting a whole project (a locked team project must still be removable). */
  private removeConnection(id: string) {
    const d = this.store.data;
    const users = d.connections.filter((c) => c.jumpChain.includes(id));
    if (users.length) throw new Error(`仍被用作跳板：${users.map((u) => u.name).join('、')}`);
    d.connections = d.connections.filter((c) => c.id !== id);
    d.history = d.history.filter((h) => h.connId !== id);
    this.store.removeSecrets(id);
    this.store.save();
    return d;
  }

  /** Recorded SSH host key of host:port (null = never connected), for the connection editor. */
  sshHostKey(host: string, port: number) {
    const k = this.store.data.knownHosts?.[`${String(host).trim().toLowerCase()}:${Number(port)}`];
    return k ? { fp: `SHA256:${k.fp}`, alg: k.alg, at: k.at } : null;
  }
  /** Forget a recorded SSH host key; the next connection records the new one. */
  sshForgetHostKey(host: string, port: number) {
    return forgetHostKey(this.store, String(host).trim(), Number(port));
  }

  async testConnection(c: Connection, password?: string) {
    // Test with unsaved settings by using a temporary record.
    const tmpId = `test-${randomUUID()}`;
    const conn = { ...c, id: tmpId };
    if (password !== undefined) this.store.setSecret('passwords', tmpId, password);
    else if (c.id) this.store.setSecret('passwords', tmpId, this.store.getSecret('passwords', c.id));
    this.store.data.connections.push(conn);
    const t0 = Date.now();
    const s = this.make(conn);
    try {
      if (s instanceof ShellSession) await s.open(80, 24, () => undefined, () => undefined);
      else await s.open();
      const ver = s instanceof RedisSession ? `Redis ${s.info}` : s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession || s instanceof EsSession || s instanceof ZkSession ? s.version : 'SSH';
      return { ok: true, ms: Date.now() - t0, version: ver, hops: s.hops };
    } catch (e: any) {
      return { ok: false, ms: Date.now() - t0, error: e.message };
    } finally {
      s.close();
      this.store.data.connections = this.store.data.connections.filter((x) => x.id !== tmpId);
      this.store.removeSecrets(tmpId);
    }
  }

  private conn(id: string): Connection {
    const c = this.store.data.connections.find((x) => x.id === id);
    if (!c) throw new Error('连接不存在');
    return c;
  }

  private make(c: Connection): Session {
    if (c.type === 'redis') return new RedisSession(this.store, c);
    if (c.type === 'ssh') return new ShellSession(this.store, c);
    if (c.type === 'kafka') return new KafkaSession(this.store, c);
    if (c.type === 'nacos') return new NacosSession(this.store, c);
    if (c.type === 'es') return new EsSession(this.store, c);
    if (c.type === 'zk') return new ZkSession(this.store, c);
    return new SqlSession(this.store, c);
  }

  /** Team projects that are read-only or revoked on this machine can't be edited (teamlock.ts). */
  private editable(p: Project | undefined) {
    const b = editBlock(p);
    if (b) throw b;
    this.notLocked(p);
  }
  /** Project lock: refuse while the project is locked (projectlock.ts). */
  private notLocked(p: Project | undefined) {
    if (p && this.store.projectLocked(p.id)) throw new ProjectSecretLocked(p.id, p.name);
  }

  /**
   * Set by main.ts: asks the server whether this team project may be exported, and logs it there.
   * Personal projects never go through this. Offline / not signed in -> refused for team projects.
   */
  exportCheck?: (teamId: string, teamProjectId: string, secrets: number) => Promise<void>;

  private session<T extends Session>(sid: string, kind: new (...a: any[]) => T): T {
    const s = this.sessions.get(sid);
    if (!(s instanceof kind)) throw new Error('会话已断开，请重新连接');
    return s;
  }

  private touch(c: Connection) {
    c.lastUsedAt = Date.now();
    this.store.save();
  }

  // ---- sessions ----
  /** `initialDb`: PostgreSQL only — the database to open when the connection doesn't name one. */
  async openSession(connId: string, cols = 120, rows = 32, oneTimePassword?: string, initialDb?: string) {
    const c = this.conn(connId);
    const blocked = useBlock(projectOfConn(this.store.data, connId));
    if (blocked) throw blocked;
    this.notLocked(projectOfConn(this.store.data, connId));
    this.oneTimeFor(c, oneTimePassword);
    const sid = randomUUID();
    const s = this.make(c);
    if (s instanceof ShellSession) {
      // The shell may emit its banner/prompt before this call returns and the
      // renderer learns its sid. Buffer anything produced during open() and
      // flush it on the next tick, after the renderer has attached its listener.
      let buffer: string[] | null = [];
      const toTerm = (d: string) => {
        this.logs.get(sid)?.write(d);
        if (buffer) buffer.push(d);
        else this.emit('shell:data', sid, d);
      };
      // rz/sz handling sits on the raw byte stream.
      s.zm = new ZmodemBridge({
        text: toTerm,
        write: (b) => s.writeRaw(b),
        ask: (p) => this.zmAsk(sid, p),
        progress: (p) => this.emit('zm:event', sid, { type: 'progress', ...p }),
        done: (msg, ok) => this.emit('zm:event', sid, { type: 'done', msg, ok }),
      });
      await s.open(
        cols,
        rows,
        toTerm,
        () => {
          // Shell close fires twice (channel + client); report once. If the
          // session was still registered, the user didn't ask for this: the
          // network dropped or the server ended the shell.
          if (!this.sessions.has(sid)) return;
          this.sessions.delete(sid);
          // Keep the log open: the renderer may reconnect and move it over.
          this.logs.get(sid)?.note('连接已断开');
          this.emit('session:closed', sid, { unexpected: true });
        },
      );
      const early = buffer;
      buffer = null;
      setTimeout(() => {
        if (early && early.length) this.emit('shell:data', sid, early.join(''));
      }, 0);
    } else if (s instanceof SqlSession) await s.open(typeof initialDb === 'string' ? initialDb : undefined);
    else await s.open();
    this.sessions.set(sid, s);
    this.touch(c);
    const info = s instanceof RedisSession ? `Redis ${s.info}` : s instanceof SqlSession || s instanceof KafkaSession || s instanceof NacosSession || s instanceof EsSession || s instanceof ZkSession ? s.version : '';
    return { sid, hops: s.hops, info, home: s instanceof ShellSession ? s.home : undefined };
  }

  closeSession(sid: string) {
    // Delete first so the shell's close callback sees it's user-initiated.
    const s = this.sessions.get(sid);
    this.sessions.delete(sid);
    if (s) this.forgetOneTime((s as unknown as { conn?: Connection }).conn?.id);
    this.monPrev.delete(sid);
    s?.close();
    this.logStop(sid);
    this.edits.closeSession(sid);
  }

  // ---- Xshell import ----
  xshDefaultDirs() {
    return defaultXshellDirs();
  }
  /** Parse only; nothing is saved until xshImport. */
  xshScan(dir: string) {
    return scanXshell(dir);
  }
  /**
   * Import selected sessions. Each top-level Xshell folder becomes a project
   * (sessions in the root go to `defaultProject`); everything lands in that
   * project's test environment so nothing is silently treated as production.
   * Duplicates (same host+port+user in the target env) are skipped.
   */
  xshImport(items: XshSession[], defaultProject: string) {
    const d = this.store.data;
    const envFor = (projectName: string) => {
      let p = d.projects.find((x) => x.name === projectName);
      if (!p) {
        // Imported folders get a suggested code, left unconfirmed so the user can adjust it later.
        this.saveProject({ name: projectName, code: this.suggestProjectCode(projectName) });
        p = d.projects.find((x) => x.name === projectName)!;
        p.codeConfirmed = false;
      }
      return d.envs.find((e) => e.projectId === p!.id && e.kind === 'test') ?? d.envs.find((e) => e.projectId === p!.id)!;
    };
    let added = 0;
    let dup = 0;
    for (const it of items) {
      if (it.skip || !it.host) continue;
      const project = it.group ? it.group.split('/')[0] : defaultProject;
      const env = envFor(project);
      const exists = d.connections.some((c) => c.envId === env.id && c.type === 'ssh' && c.host === it.host && c.port === it.port && (c.username ?? '') === (it.username ?? ''));
      if (exists) { dup++; continue; }
      const sub = it.group.split('/').slice(1).join('/');
      this.saveConnection({
        id: '', envId: env.id, name: sub ? `${sub}/${it.name}` : it.name, type: 'ssh',
        host: it.host, port: it.port, username: it.username || 'root',
        authMethod: 'password', jumpChain: [], readOnly: false, confirmDanger: true,
        owner: 'personal', createdAt: 0,
      } as Connection);
      added++;
    }
    return { added, dup };
  }

  // ---- remote edit ----
  async editOpen(sid: string, remote: string) {
    const e = await this.edits.open(sid, remote);
    return { id: e.id, local: e.local };
  }
  editList(sid?: string) {
    return this.edits.list().filter((e) => !sid || e.sid === sid).map((e) => ({ id: e.id, remote: e.remote, uploads: e.uploads, error: e.lastError }));
  }
  editClose(id: string) {
    this.edits.close(id);
  }
  /** Force an upload now (e.g. after an earlier failure). */
  editSync(id: string) {
    return this.edits.sync(id);
  }

  // ---- session logs ----
  private logs = new Map<string, SessionLog>();
  /** Default log folder: next to the data dir, so the portable build keeps logs on the USB stick. */
  logDefaultDir() {
    return path.join(path.dirname(this.store.dir), 'logs');
  }
  logStart(sid: string, dir?: string) {
    const s = this.session(sid, ShellSession);
    if (this.logs.has(sid)) return this.logs.get(sid)!.file;
    const d = dir && path.isAbsolute(dir) ? dir : this.logDefaultDir();
    const header = `${s.conn.name}  ${s.conn.username ?? ''}@${s.conn.host}:${s.conn.port}${s.hops.length ? '  经 ' + s.hops.join(' → ') : ''}`;
    const log = new SessionLog(d, s.conn.name, header);
    this.logs.set(sid, log);
    return log.file;
  }
  logStop(sid: string) {
    const l = this.logs.get(sid);
    if (!l) return null;
    this.logs.delete(sid);
    l.close();
    return l.file;
  }
  logNote(sid: string, text: string) {
    this.logs.get(sid)?.note(text);
  }
  logStatus(sid: string) {
    return this.logs.get(sid)?.file ?? null;
  }
  /** Carry an open log over to a new session id after a reconnect. */
  logMove(fromSid: string, toSid: string) {
    const l = this.logs.get(fromSid);
    if (!l || fromSid === toSid) return;
    this.logs.delete(fromSid);
    this.logs.set(toSid, l);
    l.note('已重新连接');
  }

  /**
   * rz/sz asks the UI a question. Only paths returned here, through the dialog
   * the main process opens, are ever read or written — the renderer can't name
   * arbitrary files.
   */
  private async zmAsk(sid: string, p: ZPrompt): Promise<string[] | string | null> {
    if (!this.dialogs) return null;
    if (p.kind === 'upload') {
      this.emit('zm:event', sid, { type: 'ask', kind: 'upload' });
      return this.dialogs.openFiles();
    }
    this.emit('zm:event', sid, { type: 'ask', kind: 'download', name: p.name, size: p.size });
    return this.dialogs.saveFile(p.name);
  }

  // ---- shell ----
  shellWrite(sid: string, data: string) {
    this.session(sid, ShellSession).write(data);
  }
  shellResize(sid: string, cols: number, rows: number) {
    this.session(sid, ShellSession).resize(cols, rows);
  }
  /** Called with the completed line when the user presses Enter. Returns a verdict; UI holds the Enter if blocked. */
  shellCheck(sid: string, line: string, confirmName?: string) {
    const s = this.session(sid, ShellSession);
    const v = checkShell(line);
    // Shell read-only isn't enforceable; only danger confirmation applies.
    // A one-time group token (from syncConfirm) also counts as confirmation.
    const confirmed = confirmName === s.conn.name || this.consumeGroupToken(confirmName, sid, line);
    if (v.danger && s.conn.confirmDanger && !confirmed) {
      this.store.addHistory({ connId: s.conn.id, kind: 'shell', text: line, blocked: true });
      return { ok: false, reason: v.reason };
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'shell', text: line });
    return { ok: true };
  }

  /** Side-effect-free classification, for the sync manager to decide whether to prompt. */
  shellVerdict(line: string) {
    const v = checkShell(line);
    return { danger: v.danger, reason: v.reason };
  }

  /**
   * Sync mode: the user confirms a danger command once for the whole group by
   * typing the word shown in the prompt. The main process issues a single-use
   * token scoped to exactly these sessions and this exact line, so it can't be
   * replayed for a different command or a session that wasn't in the group.
   */
  private groupTokens = new Map<string, { sids: Set<string>; line: string; exp: number }>();
  syncConfirm(sids: string[], line: string, typed: string) {
    if (typed !== '确认') throw new Error('请输入「确认」');
    const token = randomUUID();
    this.groupTokens.set(token, { sids: new Set(sids), line, exp: Date.now() + 15000 });
    return token;
  }
  private consumeGroupToken(token: string | undefined, sid: string, line: string) {
    if (!token) return false;
    const g = this.groupTokens.get(token);
    if (!g || g.exp < Date.now() || g.line !== line || !g.sids.has(sid)) return false;
    g.sids.delete(sid);
    if (!g.sids.size) this.groupTokens.delete(token);
    return true;
  }
  sftpList(sid: string, dir: string) {
    return this.session(sid, ShellSession).list(dir);
  }
  sftpRealpath(sid: string, p: string) {
    return this.session(sid, ShellSession).realpath(p);
  }
  /** Transfers in flight (for the "restart to update" warning). */
  private activeTransfers = 0;
  private async tracked<T>(f: () => Promise<T>): Promise<T> {
    this.activeTransfers++;
    try { return await f(); } finally { this.activeTransfers--; }
  }
  /** What a restart would interrupt: open sessions and running transfers. */
  busyState() {
    return { sessions: this.sessions.size, transfers: this.activeTransfers };
  }
  /**
   * 工具包 → 传到服务器 (design/v40-pkgs.html 图 3): own SSH session (jump hosts included), mkdir -p,
   * SFTP upload, sha256sum on the server compared with the verified local hash, then optionally the
   * package's suggested command, shown to the user first and checked by the same dangerous-command
   * guard as the terminal. Progress goes out as transfer:progress with jobId = 'pkg:<connId>'.
   */
  async pkgToServer(l: { file: string; sha256: string; size: number }, connId: string, dir: string, postCmd: string | null, oneTimePassword?: string) {
    const c = this.conn(connId);
    if (c.type !== 'ssh') throw new Error('只能传到 SSH 连接');
    const blocked = useBlock(projectOfConn(this.store.data, connId));
    if (blocked) throw blocked;
    this.notLocked(projectOfConn(this.store.data, connId));
    const target = dir.trim();
    if (!/^\/[^\0\n'`$\\]*$/.test(target)) throw new Error('目标目录要写绝对路径（以 / 开头），不能含引号、$、反引号');
    if (c.readOnly) throw new Error('这个连接是只读的，不能上传文件');
    if (postCmd) {
      const v = checkShell(postCmd);
      if (v.danger) throw new Error(`上传后的命令被拦截：${v.reason}`);
    }
    const s = new ShellSession(this.store, c);
    const job = `pkg:${connId}`;
    // Same one-time password handling as openSession (counted, dropped when this upload ends).
    this.oneTimeFor(c, oneTimePassword);
    try {
      await s.connectOnly();
      const q = (p: string) => `'${p.replace(/'/g, `'\\''`)}'`;
      await s.exec(`mkdir -p ${q(target)}`, 15000);
      const remote = await this.tracked(() => s.upload(l.file, target, (done, total) => this.emit('transfer:progress', job, done, total)));
      const sum = await s.exec(`sha256sum ${q(remote)} 2>/dev/null || shasum -a 256 ${q(remote)}`, 10 * 60000);
      const got = /^([0-9a-f]{64})/.exec(sum.stdout.trim())?.[1];
      if (!got) throw new Error('上传完成，但服务器上算不出 SHA-256（没有 sha256sum），请手动核对');
      if (got !== l.sha256) throw new Error(`服务器上的文件校验不一致（${got.slice(0, 12)}…），请重新上传`);
      let out: string | undefined;
      if (postCmd) {
        const r = await s.exec(postCmd, 30 * 60000, 4 * 1024 * 1024);
        out = r.stdout;
        if (r.code) throw new Error(`文件已上传并校验通过，但上传后的命令失败（退出码 ${r.code}）：\n${r.stdout.slice(-2000)}`);
      }
      this.store.addHistory({ connId, kind: 'shell', text: `[工具包] 上传 ${path.basename(l.file)} → ${remote}${postCmd ? `；${postCmd}` : ''}` });
      return { remote, sha256: got, output: out };
    } finally { s.close(); if (c.askPassword) this.forgetOneTime(c.id); }
  }

  // ---- Java 诊断 · 从服务器采集 (javacollect.ts, design/v42-java.html) ----
  /** One SSH connection per collection, kept while the dialog is open so the steps reuse it. */
  private jdSessions = new Map<string, { s: ShellSession; me: string; connId: string; procs: JavaProc[] }>();
  /**
   * Connect and list the Java processes. Read-only commands only, so 只读 connections are allowed.
   * Returns a job id used by the following calls; jdClose() ends it.
   */
  async jdOpen(connId: string, oneTimePassword?: string) {
    const c = this.conn(connId);
    if (c.type !== 'ssh') throw new Error('只能从 SSH 连接采集');
    const blocked = useBlock(projectOfConn(this.store.data, connId));
    if (blocked) throw blocked;
    this.notLocked(projectOfConn(this.store.data, connId));
    const s = new ShellSession(this.store, c);
    this.oneTimeFor(c, oneTimePassword);
    try {
      await s.connectOnly();
      const who = await s.exec('id -un 2>/dev/null || whoami', 10000);
      const me = who.stdout.trim().split('\n')[0] || (c.username ?? '');
      const list = await s.exec(JD_LIST_SCRIPT, 20000, 1024 * 1024);
      const procs = parseProcList(list.stdout);
      const job = randomUUID();
      this.jdSessions.set(job, { s, me, connId, procs });
      this.store.addHistory({ connId, kind: 'shell', text: `[Java 诊断] 列出 Java 进程（${procs.length} 个）` });
      return { job, me, procs };
    } catch (e) {
      s.close();
      if (c.askPassword) this.forgetOneTime(c.id);
      throw e;
    }
  }
  /** Build the steps for a process (so the dialog can show them before running). */
  jdSteps(job: string, pid: number, items: CollectItem[], dumps = 3) {
    const j = this.jdSessions.get(job);
    if (!j) throw new Error('采集已结束，请重新打开');
    const p = j.procs.find((x) => x.pid === pid);
    if (!p) throw new Error('进程不在列表里，请刷新');
    return buildSteps(p, j.me, items, dumps).map((x) => ({ id: x.id, label: x.label, kind: x.kind }));
  }
  /** Run one step. The renderer drives the order and the pauses between thread dumps. */
  async jdRun(job: string, pid: number, items: CollectItem[], dumps: number, stepId: string) {
    const j = this.jdSessions.get(job);
    if (!j) throw new Error('采集已结束，请重新打开');
    const p = j.procs.find((x) => x.pid === pid);
    if (!p) throw new Error('进程不在列表里，请刷新');
    const st = buildSteps(p, j.me, items, dumps).find((x) => x.id === stepId);
    if (!st) throw new Error('没有这一步');
    const t0 = Date.now();
    try {
      const r = await j.s.exec(st.cmd, st.timeoutMs, st.maxBytes);
      const bad = explainFailure(r.stdout, r.code);
      const looksOk = st.kind === 'threads' ? /java\.lang\.Thread\.State:/.test(r.stdout) : st.kind === 'histo' ? /#instances/.test(r.stdout) : st.kind === 'hserr' ? /fatal error/i.test(r.stdout) : st.kind === 'flags' ? /@@FLAGS|@@CMDLINE/.test(r.stdout) : r.stdout.length > 0;
      if (st.kind === 'threads' && looksOk) this.store.addHistory({ connId: j.connId, kind: 'shell', text: `[Java 诊断] ${st.label} · ${p.name} (${p.pid})` });
      return { ok: looksOk && !(bad && !looksOk), text: r.stdout, error: looksOk ? undefined : bad ?? (r.stdout.trim().slice(0, 300) || `命令失败（退出码 ${r.code}）`), ms: Date.now() - t0, bytes: Buffer.byteLength(r.stdout) };
    } catch (e: any) {
      return { ok: false, text: '', error: e.message, ms: Date.now() - t0, bytes: 0 };
    }
  }
  jdClose(job: string) {
    const j = this.jdSessions.get(job);
    if (!j) return;
    this.jdSessions.delete(job);
    j.s.close();
    const c = this.store.data.connections.find((x) => x.id === j.connId);
    if (c?.askPassword) this.forgetOneTime(c.id);
  }

  async sftpUpload(sid: string, local: string, remoteDir: string, jobId: string) {
    const s = this.session(sid, ShellSession);
    await this.tracked(() => s.upload(local, remoteDir, (done, total) => this.emit('transfer:progress', jobId, done, total)));
  }
  async sftpDownload(sid: string, remote: string, local: string, jobId: string) {
    const s = this.session(sid, ShellSession);
    await this.tracked(() => s.download(remote, local, (done, total) => this.emit('transfer:progress', jobId, done, total)));
  }
  /** File or folder upload; progress carries file counts for folders. */
  async sftpUploadTree(sid: string, local: string, remoteDir: string, jobId: string) {
    const s = this.session(sid, ShellSession);
    if (s.conn.readOnly) throw new Error('只读连接不能上传');
    await this.tracked(() => s.uploadTree(local, remoteDir, (p) => this.emit('transfer:progress', jobId, p.bytes, p.totalBytes, p)));
  }
  async sftpDownloadTree(sid: string, remote: string, localDir: string, jobId: string) {
    const s = this.session(sid, ShellSession);
    return this.tracked(() => s.downloadTree(remote, localDir, (p) => this.emit('transfer:progress', jobId, p.bytes, p.totalBytes, p)));
  }
  sftpMkdir(sid: string, p: string) {
    const s = this.session(sid, ShellSession);
    // Same rule as rename / delete: a read-only connection doesn't create anything on the server.
    if (s.conn.readOnly) throw new Error('只读连接不能新建目录');
    return s.mkdir(p);
  }
  sftpRemove(sid: string, p: string, dir: boolean, confirmName?: string) {
    const s = this.session(sid, ShellSession);
    if (s.conn.readOnly) throw new Error('只读连接不能删除文件');
    if (s.conn.confirmDanger && confirmName !== s.conn.name) throw new GuardBlocked({ write: true, danger: true, reason: `删除 ${p}` }, false);
    return s.remove(p, dir);
  }
  sftpRename(sid: string, from: string, to: string) {
    const s = this.session(sid, ShellSession);
    if (s.conn.readOnly) throw new Error('只读连接不能重命名文件');
    return s.rename(from, to);
  }
  /** chmod: permission bits only (0..0o7777). Read-only connections refuse. */
  sftpChmod(sid: string, p: string, mode: number) {
    const s = this.session(sid, ShellSession);
    if (s.conn.readOnly) throw new Error('只读连接不能修改权限');
    if (!Number.isInteger(mode) || mode < 0 || mode > 0o7777) throw new Error('权限值不对');
    return s.chmod(p, mode);
  }
  /** New empty file; refuses to overwrite one that exists. */
  sftpTouch(sid: string, p: string) {
    const s = this.session(sid, ShellSession);
    if (s.conn.readOnly) throw new Error('只读连接不能新建文件');
    return s.touch(p);
  }
  sftpStat(sid: string, p: string) {
    return this.session(sid, ShellSession).stat(p);
  }

  // ---- redis ----
  redisScan(sid: string, pattern: string, cursor: string) {
    return this.session(sid, RedisSession).scan(pattern, cursor);
  }
  redisGet(sid: string, key: string) {
    return this.session(sid, RedisSession).get(key);
  }
  async redisExec(sid: string, line: string, confirmName?: string) {
    const s = this.session(sid, RedisSession);
    const argv = tokenizeRedis(line);
    if (!argv.length) return null;
    const v = checkRedis(argv);
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'redis', text: line, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'redis', text: line });
    return s.exec(argv);
  }

  // ---- kafka ----
  private kafkaGuard(s: KafkaSession, text: string, v: Verdict, confirmName?: string) {
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'kafka', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'kafka', text });
  }
  kfBrokers(sid: string) {
    return this.session(sid, KafkaSession).brokers();
  }
  kfTopics(sid: string) {
    return this.session(sid, KafkaSession).topics();
  }
  kfTopic(sid: string, topic: string) {
    return this.session(sid, KafkaSession).topicDetail(topic);
  }
  kfTopicConfig(sid: string, topic: string) {
    return this.session(sid, KafkaSession).topicConfig(topic);
  }
  kfGroups(sid: string) {
    return this.session(sid, KafkaSession).groups();
  }
  kfGroup(sid: string, groupId: string) {
    return this.session(sid, KafkaSession).groupDetail(groupId);
  }
  kfBrowse(sid: string, topic: string, partition: number, opts: { from?: string; limit: number }) {
    return this.session(sid, KafkaSession).browse(topic, partition, opts);
  }
  kfResetPlan(sid: string, groupId: string, topic: string, target: ResetTarget) {
    return this.session(sid, KafkaSession).resetPlan(groupId, topic, target);
  }
  /** The plan is recomputed here; the renderer's copy is only used for the preview. */
  async kfResetApply(sid: string, groupId: string, topic: string, target: ResetTarget, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `reset-offsets --group ${groupId} --topic ${topic} --to ${JSON.stringify(target)}`,
      { write: true, danger: true, reason: '重置消费组 Offset 会让消费者重复消费或跳过消息' }, confirmName);
    const plan: ResetPlan[] = await s.resetPlan(groupId, topic, target);
    await s.resetApply(groupId, topic, plan);
    return plan;
  }
  async kfProduce(sid: string, topic: string, msg: { key?: string; value: string; partition?: number; headers?: Record<string, string> }) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `produce --topic ${topic}` + (msg.key ? ` --key ${msg.key}` : ''), { write: true, danger: false, reason: '发送消息' });
    return s.produce(topic, msg);
  }
  async kfCreateTopic(sid: string, name: string, partitions: number, replicas: number, configs: Record<string, string> = {}) {
    const s = this.session(sid, KafkaSession);
    const cfg = Object.entries(configs).map(([k, v]) => ` --config ${k}=${v}`).join('');
    this.kafkaGuard(s, `create --topic ${name} --partitions ${partitions} --replication-factor ${replicas}${cfg}`, { write: true, danger: false, reason: '创建 Topic' });
    return s.createTopic(name, partitions, replicas, configs);
  }
  async kfAlterTopicConfig(sid: string, topic: string, set: Record<string, string>, reset: string[], confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    const prod = this.store.data.envs.find((e) => e.id === s.conn.envId)?.kind === 'prod';
    // Shortening retention deletes old messages at the next cleanup.
    const risky = prod || 'retention.ms' in set || 'retention.bytes' in set || set['cleanup.policy'] !== undefined;
    this.kafkaGuard(s, `alter --topic ${topic} ${Object.entries(set).map(([k, v]) => `${k}=${v}`).join(',')}${reset.length ? ` --delete-config ${reset.join(',')}` : ''}`,
      { write: true, danger: risky, reason: '修改 Topic 配置（缩短保留时间会删除旧消息）' }, confirmName);
    return s.alterTopicConfig(topic, set, reset);
  }
  async kfPurgeTopic(sid: string, topic: string, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `delete-records --topic ${topic} --all`, { write: true, danger: true, reason: `清空 Topic ${topic} 的全部消息，不可恢复` }, confirmName);
    return s.purgeTopic(topic);
  }
  async kfCreateGroup(sid: string, groupId: string, topic: string, from: 'earliest' | 'latest') {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `create-group ${groupId} --topic ${topic} --from ${from}`, { write: true, danger: false, reason: '新建消费组' });
    return s.createGroup(groupId, topic, from);
  }
  async kfDeleteGroup(sid: string, groupId: string, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `delete-group ${groupId}`, { write: true, danger: true, reason: `删除消费组 ${groupId}，它的消费进度会丢失` }, confirmName);
    return s.deleteGroup(groupId);
  }
  async kfAddPartitions(sid: string, topic: string, count: number, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    // Partitions can't be removed again, and adding them changes key-to-partition mapping.
    this.kafkaGuard(s, `alter --topic ${topic} --partitions ${count}`, { write: true, danger: true, reason: '扩分区不可撤销，且会改变按 key 分区的映射' }, confirmName);
    return s.addPartitions(topic, count);
  }
  async kfDeleteTopic(sid: string, topic: string, confirmName?: string) {
    const s = this.session(sid, KafkaSession);
    this.kafkaGuard(s, `delete --topic ${topic}`, { write: true, danger: true, reason: '删除 Topic 会丢失全部消息' }, confirmName);
    return s.deleteTopic(topic);
  }

  // ---- nacos ----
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

  // ---- elasticsearch ----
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

  // ---- redis structured writes ----
  private redisGuard(s: RedisSession, text: string, v: Verdict, confirmName?: string) {
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'redis', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'redis', text });
  }
  /** `exists: true` is returned (nothing written) when mode is 'new' and the key is already there. */
  async redisCreate(sid: string, key: string, type: string, items: string[][], ttl: number | undefined, mode: 'new' | 'replace' | 'merge', confirmName?: string) {
    const s = this.session(sid, RedisSession);
    if (!key) throw new Error('请填写 key');
    if (!['string', 'hash', 'list', 'set', 'zset', 'stream'].includes(type)) throw new Error('类型不对');
    if (items.length > 10000) throw new Error('一次最多 10000 项');
    // Replacing an existing key throws away its old value: same weight as DEL.
    const v: Verdict = mode === 'replace' ? { write: true, danger: true, reason: `覆盖已存在的 key ${key}，原来的内容会丢失` } : { write: true, danger: false, reason: '新建 key' };
    this.redisGuard(s, `${mode === 'replace' ? 'REPLACE' : mode === 'merge' ? 'MERGE' : 'CREATE'} ${type} ${key} (${items.length} 项)${ttl ? ` EX ${ttl}` : ''}`, v, confirmName);
    return s.create(key, type, items, ttl, mode);
  }
  async redisEdit(sid: string, key: string, op: string, a: string, b?: string, c?: string, confirmName?: string) {
    const s = this.session(sid, RedisSession);
    const del = /^(hdel|lremAt|srem|zrem|xdel)$/.test(op);
    this.redisGuard(s, `${op} ${key} ${a}${b !== undefined ? ' ' + b : ''}`.slice(0, 500), { write: true, danger: false, reason: del ? '删除元素' : '修改数据' }, confirmName);
    return s.edit(key, op, a, b, c);
  }

  // ---- sql ----
  sqlTree(sid: string) {
    return this.session(sid, SqlSession).tree();
  }
  sqlDatabases(sid: string) {
    return this.session(sid, SqlSession).databases();
  }
  sqlObjects(sid: string, db: string) {
    return this.session(sid, SqlSession).objects(db);
  }
  // ---- PostgreSQL: databases vs schemas (user request 2026-12-04) ----
  /** The PG databases on this server, and which one the session is on. MySQL returns []. */
  sqlPgDatabases(sid: string) {
    return this.session(sid, SqlSession).pgDatabases();
  }
  /** Reconnect the session to another PG database; the tab stays open. Returns the new database. */
  async sqlPgSwitch(sid: string, db: string) {
    const s = this.session(sid, SqlSession);
    await s.switchDatabase(db);
    return { db: s.pgDb! };
  }
  sqlPgCurrent(sid: string) {
    return this.session(sid, SqlSession).pgDb;
  }
  sqlColumns(sid: string, db: string, table: string) {
    return this.session(sid, SqlSession).columns(db, table);
  }
  sqlIndexes(sid: string, db: string, table: string) {
    return this.session(sid, SqlSession).indexes(db, table);
  }
  sqlDdl(sid: string, db: string, table: string) {
    return this.session(sid, SqlSession).ddl(db, table);
  }
  sqlTableData(sid: string, db: string, table: string, opts: { where?: string; order?: string; page: number; size: number }) {
    return this.session(sid, SqlSession).tableData(db, table, opts);
  }
  /** Preview only: returns the statements the grid would run, with values shown inline. */
  async sqlPlanEdits(sid: string, db: string, table: string, edits: RowEdit[], inserts: Record<string, unknown>[], deletes: Record<string, unknown>[]) {
    const s = this.session(sid, SqlSession);
    const cols = await s.columns(db, table);
    return this.buildGridStmts(s, db, table, cols, edits, inserts, deletes).map((x) => x.preview);
  }
  /** Builds the statements again from the column list here; the renderer's preview text is never executed. */
  async sqlApplyEdits(sid: string, db: string, table: string, edits: RowEdit[], inserts: Record<string, unknown>[], deletes: Record<string, unknown>[], confirmName?: string) {
    const s = this.session(sid, SqlSession);
    const cols = await s.columns(db, table);
    const stmts = this.buildGridStmts(s, db, table, cols, edits, inserts, deletes);
    if (!stmts.length) return [];
    const prod = this.store.data.envs.find((e) => e.id === s.conn.envId)?.kind === 'prod';
    const text = stmts.map((x) => x.preview).join(';\n');
    const v: Verdict = { write: true, danger: prod || deletes.length > 0, reason: deletes.length ? `删除 ${deletes.length} 行` : '修改生产数据' };
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'sql', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'sql', text });
    return s.applyWrites(stmts);
  }
  sqlTableSpec(sid: string, db: string, table: string) {
    return this.session(sid, SqlSession).tableSpec(db, table);
  }
  sqlTypes(sid: string) {
    return this.session(sid, SqlSession).dialect === 'pg' ? PG_TYPES : MYSQL_TYPES;
  }
  /** Preview for the designer. `before` set means ALTER of an existing table. */
  sqlPlanTable(sid: string, db: string, spec: TableSpec, before?: TableSpec) {
    const d = this.session(sid, SqlSession).dialect;
    if (!before) return { sql: buildCreateTable(d, db, spec), drops: [] as string[] };
    return buildAlterTable(d, db, before, spec);
  }
  /**
   * Builds DDL again here from the spec (the preview text is never executed) and runs it.
   * Creating is a normal write; altering is danger in prod or whenever columns are dropped.
   */
  async sqlApplyTable(sid: string, db: string, spec: TableSpec, before: TableSpec | undefined, confirmName?: string) {
    const s = this.session(sid, SqlSession);
    const plan = this.sqlPlanTable(sid, db, spec, before);
    if (!plan.sql.length) return { sql: [] };
    const prod = this.store.data.envs.find((e) => e.id === s.conn.envId)?.kind === 'prod';
    const text = plan.sql.join(';\n');
    const v: Verdict = before
      ? { write: true, danger: prod || plan.drops.length > 0, reason: plan.drops.length ? `删除字段 ${plan.drops.join('、')}，这些列的数据会丢失` : '修改生产环境表结构' }
      : { write: true, danger: prod, reason: '在生产环境建表' };
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'sql', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'sql', text });
    await s.runDdl(plan.sql);
    return { sql: plan.sql };
  }
  /** Drop table / truncate / create db / drop db, built from names (never raw SQL from the UI). */
  async sqlObjectOp(sid: string, op: 'dropTable' | 'truncate' | 'createDb' | 'dropDb', db: string, table: string | undefined, confirmName?: string) {
    const s = this.session(sid, SqlSession);
    const d = s.dialect;
    const q = (x: string) => quoteIdent(d, x);
    let sql: string, v: Verdict;
    if (op === 'createDb') { sql = d === 'pg' ? `CREATE SCHEMA ${q(db)}` : `CREATE DATABASE ${q(db)} DEFAULT CHARACTER SET utf8mb4`; v = { write: true, danger: false, reason: '新建库' }; }
    else if (op === 'dropDb') { sql = d === 'pg' ? `DROP SCHEMA ${q(db)}` : `DROP DATABASE ${q(db)}`; v = { write: true, danger: true, reason: `删除整个库 ${db} 及其中所有表` }; }
    else if (op === 'truncate') { sql = `TRUNCATE TABLE ${qualified(d, db, table!)}`; v = { write: true, danger: true, reason: `清空表 ${table} 的全部数据` }; }
    else { sql = `DROP TABLE ${qualified(d, db, table!)}`; v = { write: true, danger: true, reason: `删除表 ${table} 及全部数据` }; }
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'sql', text: sql, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'sql', text: sql });
    await s.runDdl([sql]);
    return sql;
  }
  private buildGridStmts(s: SqlSession, db: string, table: string, cols: ColInfo[], edits: RowEdit[], inserts: Record<string, unknown>[], deletes: Record<string, unknown>[]) {
    const d = s.dialect;
    if (edits.length + inserts.length + deletes.length > 500) throw new Error('一次最多提交 500 处修改');
    return [
      ...buildDeleteRows(d, db, table, cols, deletes),
      ...(edits.length ? buildUpdates(d, db, table, cols, edits) : []),
      ...inserts.map((v) => buildInsert(d, db, table, cols, v)),
    ];
  }
  async sqlRun(sid: string, text: string, confirmName?: string) {
    const s = this.session(sid, SqlSession);
    const v = checkSql(text);
    try {
      enforce(s.conn, v, confirmName);
    } catch (e) {
      this.store.addHistory({ connId: s.conn.id, kind: 'sql', text, blocked: true });
      throw e;
    }
    this.store.addHistory({ connId: s.conn.id, kind: 'sql', text });
    return s.run(text);
  }

  // ---- certs ----
  importCert(name: string, pem: string, passphrase?: string, kindOverride?: CertKind, envId?: string) {
    if (envId && !this.store.data.envs.some((e) => e.id === envId)) throw new Error('环境不存在');
    const info = inspectPem(pem, passphrase);
    const kind = kindOverride ?? info.kind;
    const id = randomUUID();
    this.store.data.certs.push({ id, name, kind, subject: info.subject, notAfter: info.notAfter, owner: 'personal', createdAt: Date.now(), envId: envId || undefined, fingerprint: fingerprintPem(pem) });
    this.store.setSecret('certs', id, pem.trim() + '\n');
    if (passphrase) this.store.setSecret('passphrases', id, passphrase);
    this.store.save();
    return this.store.data.certs;
  }
  /** Label for a cert's location, e.g. "liteaiss / 测试" or "通用". */
  private certPlace(envId?: string) {
    const env = envId && this.store.data.envs.find((e) => e.id === envId);
    if (!env) return '通用';
    const p = this.store.data.projects.find((x) => x.id === env.projectId);
    return `${p?.name ?? '?'} / ${env.name}`;
  }
  /** Scan dropped files/folders and return the import preview (nothing is saved). */
  scanCerts(paths: string[]): ScanItem[] {
    if (!Array.isArray(paths) || !paths.length) return [];
    const existing = new Map<string, string>();
    for (const c of this.store.data.certs) {
      const fp = c.fingerprint ?? (() => { const s = this.store.getSecret('certs', c.id); return s ? fingerprintPem(s) : ''; })();
      if (fp) existing.set(fp, `${this.certPlace(c.envId)} / ${c.name}`);
    }
    const items = scanCertFiles(paths, existing);
    this.scannedCertPaths = new Set(items.filter((i) => i.status !== 'skip').map((i) => i.path));
    return items;
  }
  private scannedCertPaths = new Set<string>();
  /**
   * Import the chosen preview rows into an environment (or 通用). Files are re-read from disk
   * by path; only paths returned by the latest scan are accepted.
   */
  importScanned(envId: string | undefined, picks: { path: string; name: string; kind: CertKind; passphrase?: string }[]) {
    if (envId && !this.store.data.envs.some((e) => e.id === envId)) throw new Error('环境不存在');
    const failed: { name: string; error: string }[] = [];
    let ok = 0;
    for (const p of picks) {
      try {
        if (!this.scannedCertPaths.has(p.path)) throw new Error('文件不在本次扫描结果里，请重新拖入');
        if (fs.statSync(p.path).size > 1024 * 1024) throw new Error('文件超过 1MB');
        const pem = fs.readFileSync(p.path, 'utf8');
        this.importCert(p.name.trim() || 'cert', pem, p.passphrase || undefined, p.kind, envId);
        ok++;
      } catch (e: any) {
        failed.push({ name: p.name, error: e.message });
      }
    }
    return { ok, failed };
  }
  /** Move a cert to another environment (undefined = 通用) and/or rename it. */
  updateCert(id: string, patch: { name?: string; envId?: string | null }) {
    const c = this.store.data.certs.find((x) => x.id === id);
    if (!c) throw new Error('证书不存在');
    if (patch.name !== undefined) { const n = patch.name.trim(); if (!n) throw new Error('名称不能为空'); c.name = n; }
    if (patch.envId !== undefined) {
      if (patch.envId && !this.store.data.envs.some((e) => e.id === patch.envId)) throw new Error('环境不存在');
      c.envId = patch.envId || undefined;
    }
    this.store.save();
    return this.store.data.certs;
  }
  deleteCert(id: string) {
    const d = this.store.data;
    const users = d.connections.filter((c) => c.keyId === id || c.tls?.caId === id || c.tls?.certId === id || c.tls?.keyId === id);
    if (users.length) throw new Error(`仍被连接使用：${users.map((u) => u.name).join('、')}`);
    d.certs = d.certs.filter((c) => c.id !== id);
    this.store.removeSecrets(id);
    this.store.save();
    return d.certs;
  }

  // ---- project packs (.sdpack) ----
  private secrets() {
    return { get: (k: keyof Vault, id: string) => this.store.getSecret(k, id) };
  }
  /** Summary for the export dialog (counts and personal-key warnings; no secrets). */
  planProjectExport(o: { projectId: string; envIds: string[]; certs: boolean; commands: boolean; excludeCerts?: string[] }) {
    const p = planExport(this.store.data, { ...o, secrets: false });
    return {
      conns: p.conns.length,
      jumps: p.jumps.map((j) => ({ name: j.name, project: this.certPlace(j.envId) })),
      certs: p.certs.length,
      passwords: [...p.conns, ...p.jumps].filter((c) => this.store.getSecret('passwords', c.id)).length,
      personal: p.personal,
      commands: p.commands.length,
    };
  }
  /**
   * Build and encrypt a pack, then write it where the user picks in a native save dialog.
   * The renderer never supplies the output path. Returns null if the dialog is cancelled.
   */
  /** Folder exports go to by default: the last one used, else the Desktop. */
  defaultExportDir() {
    const last = this.store.data.lastExportDir;
    if (last && fs.existsSync(last)) return last;
    return path.join(os.homedir(), 'Desktop');
  }
  /** Folder picker for the export dialog (the user picks a folder, never types a file name). */
  async pickExportDir() {
    return (await this.dialogs?.pickDir?.('选择导出到哪个文件夹', this.defaultExportDir())) ?? null;
  }
  /**
   * Build and encrypt a pack and write it into `dir` with a generated name
   * (项目名-日期.sdpack, numbered if it already exists). No save dialog.
   */
  async exportProject(o: Omit<ExportOpts, 'exportedBy'> & { passphrase: string; dir: string }) {
    let user = 'unknown';
    try { user = os.userInfo().username; } catch { /* some accounts have no user info */ }
    if (!o.dir || !path.isAbsolute(o.dir)) throw new Error('请选择导出文件夹');
    if (!fs.existsSync(o.dir) || !fs.statSync(o.dir).isDirectory()) throw new Error(`文件夹不存在：${o.dir}`);
    // Personal projects: unrestricted, signed in or not. Team projects: ask the server first
    // (permission + audit). The pack itself is still built here from the local copy.
    const proj = this.store.data.projects.find((p) => p.id === o.projectId);
    const link = linkOf(proj);
    if (link) {
      const used = useBlock(proj);
      if (used) throw used;
      if (!this.exportCheck) throw new Error('团队项目导出需要登录团队账号');
      const plan = planExport(this.store.data, { ...o, secrets: false });
      const n = o.secrets ? [...plan.conns, ...plan.jumps].filter((c) => this.store.getSecret('passwords', c.id)).length : 0;
      await this.exportCheck(link.teamId, link.teamProjectId, n);
    }
    const pack = buildPack(this.store.data, this.secrets(), { ...o, exportedBy: user });
    const blob = sealPack(pack, o.passphrase);
    const date = new Date().toISOString().slice(0, 10);
    // Windows rejects \/:*?"<>| in file names; keep the project name readable otherwise.
    const safe = pack.project.name.replace(/[\\/:*?"<>|]/g, '_').trim() || 'project';
    let file = path.join(o.dir, `${safe}-${date}.sdpack`);
    for (let i = 2; fs.existsSync(file); i++) file = path.join(o.dir, `${safe}-${date}(${i}).sdpack`);
    try {
      fs.writeFileSync(file, blob, { flag: 'wx' });
    } catch (e: any) {
      throw new Error(`写文件失败：${file}（${e.code === 'EACCES' || e.code === 'EPERM' ? '没有写入权限，换个文件夹试试' : e.message}）`);
    }
    const size = fs.statSync(file).size;
    if (size !== blob.length) throw new Error(`文件写入不完整：${file}`);
    this.store.data.lastExportDir = o.dir;
    this.store.save();
    return { file, size, conns: pack.conns.length, certs: pack.certs.length, skipped: pack.skipped ?? [] };
  }
  /** Show an exported file in Explorer. Only files with the pack extension. */
  showPackFile(file: string) {
    if (!/\.sdpack$/i.test(file) || !fs.existsSync(file)) throw new Error('文件不存在');
    return this.dialogs?.showItem?.(file);
  }
  /** Ask for a pack file in a native open dialog (path is returned so the passphrase step can use it). */
  async pickProjectPack() {
    return (await this.dialogs?.openPack?.()) ?? null;
  }
  /** Decrypt a pack file and keep it in memory until applied or replaced. */
  openProjectPack(file: string, passphrase: string, target?: string | null) {
    if (!/\.sdpack$/i.test(file)) throw new Error('请选择 .sdpack 项目包');
    const st = fs.statSync(file);
    if (st.size > 50 * 1024 * 1024) throw new Error('文件过大，不像项目包');
    this.openPack = openPack(fs.readFileSync(file), passphrase);
    return previewImport(this.store.data, this.secrets(), this.openPack, target);
  }
  /** Recompute the preview for a different target project. */
  previewProjectPack(target?: string | null) {
    if (!this.openPack) throw new Error('请先打开项目包');
    return previewImport(this.store.data, this.secrets(), this.openPack, target);
  }
  applyProjectPack(ch: ApplyChoice) {
    if (!this.openPack) throw new Error('请先打开项目包');
    const r = applyPack({
      data: this.store.data,
      get: (k, id) => this.store.getSecret(k, id),
      set: (k, id, v) => this.store.setSecret(k, id, v),
      save: () => this.store.save(),
    }, this.openPack, ch);
    this.openPack = undefined;
    return r;
  }
  closeProjectPack() { this.openPack = undefined; }
  private openPack: Pack | undefined;

  // ---- API client (Postman-like) ----
  private apiData() {
    const d = this.store.data as any;
    d.apiRequests ??= [];
    d.apiVars ??= {};
    d.apiHistory ??= [];
    return d as { apiRequests: ApiRequest[]; apiVars: Record<string, ApiVar[]>; apiHistory: HistoryEntry[] };
  }
  /** Saved requests, variables (secrets masked) and history for one project. */
  apiList(projectId: string) {
    const d = this.apiData();
    const vars = (d.apiVars[projectId] ?? []).map((v) => ({ ...v, values: v.secret ? Object.fromEntries(Object.keys(v.values).map((k) => [k, this.store.getSecret('passwords', `apivar:${projectId}:${v.name}:${k}`) ? '••••••' : ''])) : v.values }));
    return {
      requests: d.apiRequests.filter((r) => r.projectId === projectId),
      vars,
      history: d.apiHistory.filter((h) => h.projectId === projectId).slice(0, HISTORY_LIMIT),
    };
  }
  apiSave(r: ApiRequest) {
    if (!this.store.data.projects.some((p) => p.id === r.projectId)) throw new Error('项目不存在');
    const d = this.apiData();
    const c = cleanRequest(r);
    const i = d.apiRequests.findIndex((x) => x.id === c.id);
    if (i >= 0) d.apiRequests[i] = c; else d.apiRequests.push(c);
    this.store.save();
    return c;
  }
  apiDelete(id: string) {
    const d = this.apiData();
    d.apiRequests = d.apiRequests.filter((x) => x.id !== id);
    this.store.save();
  }
  apiClearHistory(projectId: string) {
    const d = this.apiData();
    d.apiHistory = d.apiHistory.filter((h) => h.projectId !== projectId);
    this.store.save();
  }
  /**
   * Save the project's variables. Secret values go to the vault; '••••••' means "unchanged".
   * {ip} is reserved: it always comes from the environment's SSH connection.
   */
  apiSaveVars(projectId: string, vars: ApiVar[]) {
    if (!this.store.data.projects.some((p) => p.id === projectId)) throw new Error('项目不存在');
    const envs = new Set(this.store.data.envs.filter((e) => e.projectId === projectId).map((e) => e.id));
    const d = this.apiData();
    const old = d.apiVars[projectId] ?? [];
    const out: ApiVar[] = [];
    const names = new Set<string>();
    for (const v of vars) {
      const name = String(v.name ?? '').trim();
      if (!name) continue;
      if (!/^[a-zA-Z_][\w.-]*$/.test(name)) throw new Error(`变量名只能用字母、数字、下划线：${name}`);
      if (name === 'ip') throw new Error('{ip} 是保留变量，自动取环境 SSH 的地址');
      if (names.has(name)) throw new Error(`变量重名：${name}`);
      names.add(name);
      const values: Record<string, string> = {};
      for (const [envId, val] of Object.entries(v.values ?? {})) {
        if (!envs.has(envId)) continue;
        if (v.secret) {
          const key = `apivar:${projectId}:${name}:${envId}`;
          if (val !== '••••••') this.store.setSecret('passwords', key, String(val));
          values[envId] = '';
        } else values[envId] = String(val);
      }
      out.push({ name, secret: !!v.secret, values });
    }
    // Drop vault entries of removed secret vars / envs.
    for (const v of old) if (v.secret) for (const envId of envs) {
      const still = out.find((x) => x.name === v.name && x.secret);
      if (!still) this.store.setSecret('passwords', `apivar:${projectId}:${v.name}:${envId}`, undefined);
    }
    d.apiVars[projectId] = out;
    this.store.save();
    return this.apiList(projectId).vars;
  }
  /** All variable values for one environment, secrets decrypted; {ip} from the env's SSH. */
  private apiVarsFor(projectId: string, envId: string): Record<string, string> {
    const d = this.apiData();
    const out: Record<string, string> = {};
    for (const v of d.apiVars[projectId] ?? []) {
      out[v.name] = v.secret ? this.store.getSecret('passwords', `apivar:${projectId}:${v.name}:${envId}`) ?? '' : v.values[envId] ?? '';
    }
    const ssh = this.store.data.connections.find((c) => c.envId === envId && c.type === 'ssh');
    if (ssh) out.ip = ssh.host;
    return out;
  }
  /** What would be sent (variables filled), without sending: for the "实际发送" line and copy-as-curl. */
  apiPreview(r: ApiRequest, envId: string) {
    const b = build(cleanRequest(r), this.apiVarsFor(r.projectId, envId));
    // Mask secret values in the preview text.
    const secrets = (this.apiData().apiVars[r.projectId] ?? []).filter((v) => v.secret).map((v) => this.apiVarsFor(r.projectId, envId)[v.name]).filter((x) => x && x.length >= 3);
    const mask = (s: string) => secrets.reduce((acc, sec) => acc.split(sec).join('••••••'), s);
    return { url: mask(b.url), missing: b.missing, typeErrors: b.typeErrors, curl: toCurl(b, r.insecure), curlMasked: mask(toCurl(b, r.insecure)), needsConfirm: WRITE_METHODS.has(b.method) && this.store.data.envs.find((e) => e.id === envId)?.kind === 'prod' };
  }
  /**
   * Send a request. route 'auto' tries direct first and falls back to the env's SSH (with its jump
   * chain) when the target can't be reached directly. Production + write method needs confirmed=true.
   */
  async apiSend(r: ApiRequest, envId: string, confirmed = false) {
    const env = this.store.data.envs.find((e) => e.id === envId);
    if (!env || env.projectId !== r.projectId) throw new Error('环境不属于这个项目');
    const req = cleanRequest(r);
    const built = build(req, this.apiVarsFor(req.projectId, envId));
    if (built.missing.length) throw new Error(`变量没有值：${built.missing.map((m) => `{${m}}`).join('、')}（在「变量」里给「${env.name}」填上）`);
    if (built.typeErrors.length) throw new Error(`类型不对：${built.typeErrors.join('；')}`);
    // multipart / binary: read the files now (main process) and fill in the body.
    const b = resolveBody(built);
    if (WRITE_METHODS.has(b.method) && env.kind === 'prod' && !confirmed) {
      return { needsConfirm: true as const, method: b.method, url: b.url };
    }
    const ssh = this.store.data.connections.find((c) => c.envId === envId && c.type === 'ssh');
    const t0 = Date.now();
    let res: HttpResult;
    let via: string;
    try {
      if (req.route === 'ssh') { if (!ssh) throw new Error('这个环境没有 SSH 连接，不能经 SSH 发送'); res = await this.httpViaSsh(ssh, b, req.insecure); via = this.viaLabel(ssh); }
      else if (req.route === 'direct' || !ssh) { res = await httpSend(b, req.insecure); via = '直连'; }
      else {
        // auto: direct first; on a network-level failure, retry through SSH.
        try { res = await httpSend(b, req.insecure, 4000); via = '直连'; }
        catch (e: any) {
          if (!isNetworkError(e)) throw e;
          res = await this.httpViaSsh(ssh, b, req.insecure); via = `${this.viaLabel(ssh)}（直连不通，自动改走 SSH）`;
        }
      }
    } catch (e: any) {
      this.apiRecord(req, envId, b, { error: e.message, ms: Date.now() - t0 });
      throw e;
    }
    const ms = Date.now() - t0;
    this.apiRecord(req, envId, b, { status: res.status, ms });
    const shown = res.body.subarray(0, RESPONSE_SHOW_LIMIT);
    const text = shown.toString('utf8');
    // Extraction reads the full body (not the 5MB preview) and writes into this environment's variables.
    const extracted = this.apiApplyExtract(req, envId, res);
    const ct = res.headers.find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
    return {
      needsConfirm: false as const,
      status: res.status, statusText: res.statusText, ms, size: res.body.length, via,
      headers: res.headers, contentType: ct,
      body: text, truncated: res.body.length > RESPONSE_SHOW_LIMIT,
      pretty: /json/i.test(ct) || /^\s*[[{]/.test(text) ? prettyJson(text) : undefined,
      url: b.url,
      // Values of secret variables are not echoed back to the UI.
      extracted: extracted.map((x) => ({ ...x, value: x.ok && x.secret ? '••••••' : x.value })),
    };
  }
  /**
   * Store extracted values as variables of the environment the request was sent to. An extracted
   * variable that doesn't exist yet is created as secret when its name looks like a credential.
   */
  private apiApplyExtract(req: ApiRequest, envId: string, res: HttpResult) {
    const results = runExtract(req.extract ?? [], res.status, res.headers, res.body.toString('utf8'));
    const ok = results.filter((r) => r.ok);
    if (!ok.length) return results.map((r) => ({ ...r, secret: false }));
    const d = this.apiData();
    const vars = d.apiVars[req.projectId] ?? (d.apiVars[req.projectId] = []);
    const out = results.map((r) => {
      if (!r.ok) return { ...r, secret: false };
      let v = vars.find((x) => x.name === r.var);
      if (!v) {
        v = { name: r.var, secret: /token|secret|password|passwd|pwd|key|session|cookie|auth/i.test(r.var), values: {} };
        vars.push(v);
      }
      if (v.secret) { this.store.setSecret('passwords', `apivar:${req.projectId}:${v.name}:${envId}`, r.value!); v.values[envId] = ''; }
      else v.values[envId] = r.value!;
      return { ...r, secret: v.secret };
    });
    this.store.save();
    return out;
  }
  /** Save the last response body to a file the user picks. */
  private lastBodies = new Map<string, Buffer>();
  private viaLabel(ssh: Connection) {
    const jumps = resolveJumps(this.store, ssh);
    return `经 SSH「${ssh.name}」` + (jumps.length ? ` · 跳板 ${jumps.map((j) => j.name).join(' → ')}` : '');
  }
  private async httpViaSsh(ssh: Connection, b: Built, insecure: boolean): Promise<HttpResult> {
    // The env's SSH host itself is the hop; the target is dialed from there (so 127.0.0.1 / internal IPs work).
    const chain = await connectChain(this.store, [...resolveJumps(this.store, ssh), ssh]);
    const t = new Tunnel(chain, `经 ${ssh.name}`);
    try {
      const u = new URL(b.url);
      const port = Number(u.port) || (u.protocol === 'https:' ? 443 : 80);
      const lp = await t.open(u.hostname.replace(/^\[|\]$/g, ''), port);
      return await httpSend(b, insecure, 30000, { host: '127.0.0.1', port: lp });
    } finally {
      t.close();
    }
  }
  private apiRecord(r: ApiRequest, envId: string, b: Built, x: { status?: number; ms?: number; error?: string }) {
    const d = this.apiData();
    // URL in history has secret var values masked.
    const secrets = (d.apiVars[r.projectId] ?? []).filter((v) => v.secret).map((v) => this.apiVarsFor(r.projectId, envId)[v.name]).filter((s) => s && s.length >= 3);
    const url = secrets.reduce((acc, s) => acc.split(s).join('••••••'), b.url);
    d.apiHistory.unshift({ id: randomUUID(), projectId: r.projectId, envId, at: Date.now(), method: b.method, url, ...x, req: historySnapshot(r) });
    // Keep the last HISTORY_LIMIT per project.
    const per = new Map<string, number>();
    d.apiHistory = d.apiHistory.filter((h) => { const n = (per.get(h.projectId) ?? 0) + 1; per.set(h.projectId, n); return n <= HISTORY_LIMIT; });
    this.store.save();
  }
  /** Parse a pasted curl command; the env's SSH host becomes {ip}. */
  apiFromCurl(cmd: string, projectId: string, envId?: string) {
    const host = envId ? this.store.data.connections.find((c) => c.envId === envId && c.type === 'ssh')?.host : undefined;
    return fromCurl(cmd, projectId, host);
  }

  // ---- host monitoring (read-only, over the session's SSH) ----
  /** Previous raw counters per shell session, so each sample can compute rates. */
  private monPrev = new Map<string, RawCounters>();
  /**
   * One sample for a shell session. The renderer polls this every few seconds while the
   * monitor panel is visible; nothing runs in the background otherwise.
   */
  async monitorSample(sid: string) {
    const s = this.sessions.get(sid);
    if (!(s instanceof ShellSession)) throw new Error('只有 SSH 会话能看监控');
    let out: string;
    try {
      out = (await s.exec(MONITOR_SCRIPT)).stdout;
    } catch (e: any) {
      // Some servers forbid exec (ForceCommand, restricted shells): explain rather than fail silently.
      return { ok: false as const, reason: /administratively prohibited|not allowed|denied/i.test(e.message) ? '服务器不允许执行命令（exec 被禁用），没法看监控' : e.message };
    }
    const r = parseSample(out, this.monPrev.get(sid));
    if (r.ok) {
      this.monPrev.set(sid, r.raw);
      return { ...r, findings: findings(r, this.monThresholds()) };
    }
    return r;
  }
  monitorReset(sid: string) { this.monPrev.delete(sid); }
  private monThresholds(): Thresholds {
    return { ...DEFAULT_THRESHOLDS, ...((this.store.data as any).monThresholds ?? {}) };
  }
  monitorThresholds() { return this.monThresholds(); }
  monitorSetThresholds(t: Partial<Thresholds>) {
    const cur = this.monThresholds();
    const next = { ...cur, ...t };
    for (const [k, v] of Object.entries(next)) if (!(typeof v === 'number' && v > 0 && v <= 1000)) throw new Error(`阈值不对：${k}`);
    (this.store.data as any).monThresholds = next;
    this.store.save();
    return next;
  }

  // ---- 网络探测 (netprobe.ts / net.ts) ----
  /**
   * Every method validates the target here, so only a bare IP / host name and decimal
   * ports ever reach the system ping or one of the fixed remote scripts.
   */
  private probeTarget(host: string) {
    const bad = checkHost(host);
    if (bad) throw new Error(bad);
    return host.trim();
  }
  private probePortList(ports: string | number[]) {
    const r = parsePorts(Array.isArray(ports) ? ports.join(',') : String(ports));
    if (!r.ok) throw new Error(r.error);
    return r.ports;
  }
  /** One ping round from this PC; the renderer loops and keeps its own stats. */
  async netPing(host: string, timeoutMs = 2000) {
    return pingOnce(this.probeTarget(host), Math.max(300, Math.min(10_000, Number(timeoutMs) || 2000)));
  }
  async netPorts(host: string, ports: string | number[], timeoutMs = 3000) {
    const h = this.probeTarget(host);
    const list = this.probePortList(ports);
    return { rows: await probePorts(h, list, Math.max(300, Math.min(30_000, Number(timeoutMs) || 3000))) };
  }
  async netDns(host: string) {
    return resolveHost(this.probeTarget(host));
  }
  async netListen() {
    return localListen();
  }
  /** Where the user can probe from: every open SSH session. */
  netSources() {
    const out: { sid: string; name: string; host: string }[] = [];
    for (const [sid, s] of this.sessions) if (s instanceof ShellSession) out.push({ sid, name: s.conn.name, host: s.conn.host });
    return out;
  }
  /** Ping from a server over its existing SSH session. One round, like netPing. */
  async netRemotePing(sid: string, host: string, timeoutMs = 2000) {
    const h = this.probeTarget(host);
    const s = this.session(sid, ShellSession);
    const t = Math.max(1, Math.min(10, Math.round((Number(timeoutMs) || 2000) / 1000)));
    try {
      const { stdout } = await s.exec(remotePingScript(h, t), (t + 3) * 1000);
      return parsePing(stdout);
    } catch (e: any) {
      return { ok: false as const, reason: 'other' as const, text: this.remoteWhy(e) };
    }
  }
  async netRemotePorts(sid: string, host: string, ports: string | number[], timeoutSec = 3) {
    const h = this.probeTarget(host);
    const list = this.probePortList(ports);
    const s = this.session(sid, ShellSession);
    const t = Math.max(1, Math.min(30, Math.round(Number(timeoutSec) || 3)));
    // Worst case every port waits out the full timeout, plus room for a slow link.
    const budget = Math.min(180_000, list.length * t * 1000 + 15_000);
    const { stdout } = await s.exec(remotePortScript(h, list, t), budget).catch((e: any) => { throw new Error(this.remoteWhy(e)); });
    return parseRemotePorts(stdout, h, list, t);
  }
  async netRemoteListen(sid: string) {
    const s = this.session(sid, ShellSession);
    const { stdout } = await s.exec(remoteListenScript(), 15_000).catch((e: any) => { throw new Error(this.remoteWhy(e)); });
    return parseListen(stdout);
  }
  async netRemoteDns(sid: string, host: string) {
    const h = this.probeTarget(host);
    const s = this.session(sid, ShellSession);
    const { stdout } = await s.exec(remoteDnsScript(h), 15_000).catch((e: any) => { throw new Error(this.remoteWhy(e)); });
    return parseRemoteDns(stdout, h);
  }
  /** Restricted shells (ForceCommand) refuse exec; say that instead of a raw SSH error. */
  private remoteWhy(e: any): string {
    const m = e?.message ?? String(e);
    return /administratively prohibited|not allowed|denied/i.test(m) ? '这台服务器不允许执行命令（exec 被禁用），没法从它上面探测' : m;
  }
  /** Well-known name for a port, so the renderer doesn't duplicate the table. */
  netPortName(port: number) {
    return portName(Number(port));
  }

  // ---- web consoles ----
  /** All consoles with their resolved URL, plus the templates in effect. */
  consoleList() {
    const d = this.store.data;
    return {
      entries: (d.consoles ?? []).map((e) => ({ ...e, resolved: resolveConsole(d, e) })),
      templates: consoleTemplates(d),
      builtinCount: BUILTIN_TEMPLATES.length,
    };
  }
  consoleSave(e: ConsoleEntry, alsoEnvIds: string[] = [], rememberPort?: { key: string; port: number; path: string }) {
    const d = this.store.data;
    for (const envId of [e.envId, ...alsoEnvIds]) this.editable(projectOfEnv(d, envId));
    const prev = (d.consoles ?? []).find((x) => x.id === e.id);
    if (prev) this.editable(projectOfEnv(d, prev.envId));
    const added = saveConsole(d, e, alsoEnvIds);
    // Changing a template's port/path while adding a service updates the template itself,
    // so the next service from it uses the user's port.
    if (rememberPort) {
      const t = consoleTemplates(d).find((x) => x.key === rememberPort.key);
      if (t && (t.port !== rememberPort.port || (t.path ?? '') !== (rememberPort.path ?? ''))) saveConsoleTemplate(d, { ...t, port: rememberPort.port, path: rememberPort.path });
    }
    this.store.save();
    return added;
  }
  /** Same-named copies of this console in the project's other environments. */
  consoleSiblings(id: string) {
    const d = this.store.data;
    return siblingConsoles(d, id).map((x) => ({ id: x.id, envId: x.envId, envName: d.envs.find((e) => e.id === x.envId)?.name ?? '', url: x.url }));
  }
  /** Save an edit to a console and apply it to the chosen copies in other environments. */
  consoleSaveEverywhere(e: ConsoleEntry, siblingIds: string[]) {
    const d = this.store.data;
    const prev = (d.consoles ?? []).find((x) => x.id === e.id);
    if (!prev) throw new Error('控制台不存在');
    this.editable(projectOfEnv(d, prev.envId));
    for (const id of siblingIds) this.editable(projectOfEnv(d, (d.consoles ?? []).find((x) => x.id === id)?.envId));
    const r = saveConsoleEverywhere(d, e, siblingIds);
    this.store.save();
    return r;
  }
  consoleDelete(id: string) {
    this.editable(projectOfEnv(this.store.data, (this.store.data.consoles ?? []).find((x) => x.id === id)?.envId));
    deleteConsole(this.store.data, id); this.store.save();
  }
  consoleTemplateSave(t: ConsoleTemplate) { const r = saveConsoleTemplate(this.store.data, t); this.store.save(); return r; }
  consoleTemplateDelete(key: string) { const r = deleteConsoleTemplate(this.store.data, key); this.store.save(); return r; }
  consoleTemplatesReset() { const r = resetConsoleTemplates(this.store.data); this.store.save(); return r; }
  /** TCP-only reachability of the given consoles (direct ones; via-jump ones are skipped). */
  async consoleProbe(ids: string[]) {
    const d = this.store.data;
    const out: Record<string, { ok: boolean; ms?: number; error?: string }> = {};
    await Promise.all(ids.map(async (id) => {
      const e = (d.consoles ?? []).find((x) => x.id === id);
      if (!e) return;
      const r = resolveConsole(d, e);
      if (!r.host || !r.port) { out[id] = { ok: false, error: r.problem ?? '地址不对' }; return; }
      if (e.viaJump) { out[id] = { ok: true, error: '经跳板机，打开时再连' }; return; }
      out[id] = await probeConsole(r.host, r.port);
    }));
    return out;
  }
  /**
   * Open a console in the default browser. Direct: open the resolved URL.
   * Via jump: reuse/create a port-forward through the env's SSH, start it, open localhost.
   */
  async consoleOpen(id: string) {
    const d = this.store.data;
    const e = (d.consoles ?? []).find((x) => x.id === id);
    if (!e) throw new Error('这个控制台已被删除');
    const r = resolveConsole(d, e);
    if (!r.url || !r.host || !r.port) throw new Error(r.problem ?? '地址不对');
    if (!e.viaJump) { await this.openUrl?.(r.url); return { url: r.url }; }
    const via = ipSourceOf(d, e);
    if (!via) throw new Error('经跳板机打开需要这个环境有 SSH 连接');
    // Inside the jump host, the console is usually on the same machine: dial its own address.
    const fw = this.forwards.list();
    let rule = fw.rules.find((x) => x.via.length === 1 && x.via[0] === via.id && x.targetHost === r.host && x.targetPort === r.port);
    if (!rule) {
      const localPort = await suggestPort(r.port >= 1024 ? r.port : 18000 + r.port);
      rule = this.forwards.save({ id: '', name: `${e.name}（${this.certPlace(e.envId)}）`, via: [via.id], targetHost: r.host, targetPort: r.port, localPort, autoStart: false, openBrowser: false });
    }
    await this.forwards.start(rule.id);
    const u = new URL(r.url);
    u.hostname = '127.0.0.1';
    u.port = String(rule.localPort);
    await this.openUrl?.(u.toString());
    return { url: u.toString(), forward: rule.localPort };
  }
  /** Injected by main.ts: open an http(s) URL in the default browser. */
  openUrl?: (url: string) => Promise<void>;

  // ---- LAN transfer ----
  private receiver = new Receiver({
    offer: (o) => this.emit('lan:event', { t: 'offer', ...o }),
    progress: (p) => this.emit('lan:event', { t: 'progress', ...p }),
    done: (r) => {
      const d = this.store.data;
      d.lanReceived = [{ name: r.files.length === 1 ? path.basename(r.files[0]) : `${r.files.length} 个文件`, first: r.files[0], from: r.from, total: r.total, at: Date.now(), kind: r.kind }, ...(d.lanReceived ?? [])].slice(0, 20);
      this.store.save();
      this.emit('lan:event', { t: 'done', ...r });
    },
    error: (e) => this.emit('lan:event', { t: 'error', ...e }),
    stopped: (reason) => this.emit('lan:event', { t: 'stopped', reason }),
  });
  private sender: Sender | null = null;

  lanStatus() {
    const s = this.receiver.status();
    const d = this.store.data;
    return {
      ...s,
      port: s.running ? s.port : d.lanPort ?? DEFAULT_PORT,
      saveDir: s.running ? s.saveDir : d.lanSaveDir ?? path.join(os.homedir(), 'Desktop', '收到的文件'),
      addrs: localAddresses(),
      sending: !!this.sender,
      lastTarget: d.lanLastTarget,
      received: d.lanReceived ?? [],
    };
  }
  async lanStart(port: number, saveDir: string) {
    if (!path.isAbsolute(saveDir)) throw new Error('保存位置要是完整路径');
    await this.receiver.start(port, saveDir);
    this.store.data.lanPort = port;
    this.store.data.lanSaveDir = saveDir;
    this.store.save();
    return this.lanStatus();
  }
  lanStop() { this.receiver.stop(); return this.lanStatus(); }
  lanDecide(id: string, accept: boolean) { this.receiver.decide(id, accept); }
  async lanPickSaveDir() { return (await this.dialogs?.pickDir?.('收到的文件保存到哪个文件夹', this.lanStatus().saveDir)) ?? null; }
  /** Pick files or a folder to send; the main process chooses paths, never the renderer. */
  async lanPickFiles(folder: boolean) {
    const r = folder ? await this.dialogs?.pickDir?.('选择要发送的文件夹') : await this.dialogs?.pickFiles?.('选择要发送的文件');
    const list = !r ? [] : Array.isArray(r) ? r : [r];
    return list.map((p) => this.describeSendItem(p));
  }
  /** Size and count for something dropped onto the send area (paths come from the OS drag). */
  lanDescribe(paths: string[]) { return paths.map((p) => this.describeSendItem(p)); }
  private describeSendItem(p: string) {
    const items = expandPaths([p]);
    return { path: p, name: path.basename(p), folder: fs.statSync(p).isDirectory(), files: items.length, size: items.reduce((a, b) => a + b.size, 0) };
  }
  async lanSend(o: { ip: string; port: number; code: string; paths: string[]; kind?: 'files' | 'pack' }) {
    if (this.sender) throw new Error('已经在发送了，等这次发完');
    const s = new Sender();
    this.sender = s;
    this.store.data.lanLastTarget = { ip: o.ip, port: o.port };
    this.store.save();
    try {
      return await s.send({ ...o, onWaiting: () => this.emit('lan:event', { t: 'waiting' }), onProgress: (p) => this.emit('lan:event', { t: 'progress', id: 'send', ...p }) });
    } finally {
      this.sender = null;
    }
  }
  lanCancelSend() { this.sender?.cancel(); }
  lanShowFile(file: string) {
    if (!(this.store.data.lanReceived ?? []).some((r) => r.first === file) || !fs.existsSync(file)) throw new Error('文件不存在');
    return this.dialogs?.showItem?.(file);
  }

  // ---- 备忘录 (notes.ts): personal, in the encrypted vault ----
  /** All notes, filtered/sorted, plus tag counts and how many issues are still open. */
  notesList(f: NoteQuery = {}) {
    const d = this.store.data;
    // Links to deleted projects / connections are dropped the first time the list is read.
    const pr = pruneLinks(this.store.notes, { projects: new Set(d.projects.map((p) => p.id)), envs: new Set(d.envs.map((e) => e.id)), conns: new Set(d.connections.map((c) => c.id)) });
    if (pr.changed) this.store.setNotes(pr.list);
    const all = pr.list;
    const open = all.filter((n) => n.kind === 'issue' && n.status === 'open').length;
    const solved = all.filter((n) => n.kind === 'issue' && n.status === 'solved').length;
    const solution = all.filter((n) => n.kind === 'solution').length;
    return { notes: queryNotes(all, f), tags: tagCounts(all), total: all.length, open, solved, solution };
  }
  noteSave(input: NoteInput) {
    const { list, note } = upsertNote(this.store.notes, input);
    this.store.setNotes(list);
    return note;
  }
  noteDelete(id: string) {
    this.store.setNotes(this.store.notes.filter((n) => n.id !== id));
  }
  /** Prefill for 「记到备忘录」 from a terminal selection. */
  noteDraftFromSelection(connId: string, sel: string) {
    const c = this.store.data.connections.find((x) => x.id === connId);
    const env = c && this.store.data.envs.find((e) => e.id === c.envId);
    return { ...noteFromSelection(String(sel ?? '').slice(0, 50_000), { conn: c?.name, host: c?.host }), connId: c?.id, envId: env?.id, projectId: env?.projectId };
  }

  // ---- commands / history / tabs ----
  saveCommand(c: CommandItem) {
    const d = this.store.data;
    const cur = d.commands.find((x) => x.id === c.id);
    if (cur) Object.assign(cur, c.builtin ? { favorite: c.favorite } : c);
    else d.commands.push({ ...c, id: randomUUID(), builtin: false, owner: 'personal' });
    this.store.save();
    return d.commands;
  }
  deleteCommand(id: string) {
    const d = this.store.data;
    if (d.commands.find((c) => c.id === id)?.builtin) throw new Error('内置命令不能删除，可取消收藏');
    d.commands = d.commands.filter((c) => c.id !== id);
    this.store.save();
    return d.commands;
  }
  history(connId?: string) {
    const h = this.store.data.history;
    return (connId ? h.filter((x) => x.connId === connId) : h).slice(-500).reverse();
  }
  saveTabs(ids: string[]) {
    this.store.data.openTabs = ids;
    this.store.save();
  }

  // ---- port forwards ----
  fwList() {
    return this.forwards.list();
  }
  fwSave(rule: ForwardRule) {
    return this.forwards.save(rule);
  }
  fwRemove(id: string) {
    this.forwards.remove(id);
    return this.forwards.list();
  }
  fwStart(id: string) {
    return this.forwards.start(id);
  }
  fwStop(id: string) {
    this.forwards.stop(id);
    return this.forwards.list();
  }
  fwSuggestPort(from: number) {
    return suggestPort(from);
  }
  fwPortFree(port: number) {
    return portFree(port);
  }

  closeAll() {
    this.receiver.stop('应用退出');
    this.sender?.cancel();
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
    for (const l of this.logs.values()) l.close();
    this.logs.clear();
    this.edits.closeAll();
    this.forwards.stopAll();
  }
}
