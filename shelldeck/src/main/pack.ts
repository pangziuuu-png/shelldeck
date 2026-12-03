import { randomUUID } from 'node:crypto';
import { encrypt, decrypt } from './crypto';
import { fingerprintPem } from './certs';
import { codeProblem, normalizeCode, suggestCode } from './projcode';
import { AppData, CertMeta, CommandItem, Connection, ConsoleEntry, EnvKind, Vault } from './types';

/**
 * Project package (.sdpack): one project's environments, connections, certs and secrets,
 * encrypted with a separate export passphrase (same AES-256-GCM + scrypt as the vault).
 * The format is meant to be reused later for team sharing.
 */
export const PACK_FORMAT = 'shelldeck-pack';
export const PACK_VERSION = 1;

export interface PackConn extends Omit<Connection, 'lastUsedAt'> {
  /** Name of the env inside the pack this connection belongs to; '' for jump hosts from other projects. */
  envName: string;
  password?: string;
}
export interface PackCert extends CertMeta { pem: string; passphrase?: string; envName: string }
export interface Pack {
  format: typeof PACK_FORMAT;
  version: number;
  exportedAt: number;
  exportedBy: string;
  /** code/note added in v0.21; older packs have the name only. */
  project: { name: string; code?: string; note?: string };
  envs: { name: string; kind: EnvKind }[];
  conns: PackConn[];
  certs: PackCert[];
  commands: Omit<CommandItem, 'id'>[];
  /** Certs left out because their content was missing (not written to the file). */
  skipped?: { name: string; reason: string }[];
  /** Web consoles (added in v0.15; absent in older packs). */
  consoles?: (Omit<ConsoleEntry, 'id' | 'envId'> & { envName: string })[];
}

export interface ExportOpts {
  projectId: string;
  envIds: string[];
  certs: boolean;
  secrets: boolean;
  commands: boolean;
  /** Cert ids to leave out (e.g. someone's personal key). */
  excludeCerts?: string[];
  exportedBy: string;
}

type Secrets = { get(kind: keyof Vault, id: string): string | undefined };

/** Ids of connections reachable as jump hosts from `conns` (transitively), excluding those already in the set. */
function jumpClosure(d: AppData, ids: Set<string>): string[] {
  const out: string[] = [];
  const queue = [...ids];
  while (queue.length) {
    const next = queue.shift();
    const c = d.connections.find((x) => x.id === next);
    for (const j of c?.jumpChain ?? []) if (!ids.has(j)) { ids.add(j); out.push(j); queue.push(j); }
  }
  return out;
}

function certIdsOf(c: Connection): string[] {
  return [c.keyId, c.tls?.caId, c.tls?.certId, c.tls?.keyId].filter((x): x is string => !!x);
}

/** What an export would contain, for the dialog's summary (no secrets). */
export function planExport(d: AppData, o: Omit<ExportOpts, 'exportedBy'>) {
  const envIds = new Set(o.envIds);
  const conns = d.connections.filter((c) => envIds.has(c.envId));
  const ids = new Set(conns.map((c) => c.id));
  const jumps = jumpClosure(d, ids).map((id) => d.connections.find((c) => c.id === id)!).filter(Boolean);
  const all = [...conns, ...jumps];
  const used = new Set(all.flatMap(certIdsOf));
  const certs = o.certs ? d.certs.filter((c) => (c.envId && envIds.has(c.envId)) || used.has(c.id)) : [];
  const excluded = new Set(o.excludeCerts ?? []);
  // A key in 通用 that some exported connection uses is likely personal; let the user decide.
  const personal = certs.filter((c) => !c.envId && (c.kind === 'ssh-key' || c.kind === 'client-key') && used.has(c.id))
    .map((c) => ({ id: c.id, name: c.name, users: all.filter((x) => certIdsOf(x).includes(c.id)).map((x) => x.name) }));
  return {
    conns, jumps,
    certs: certs.filter((c) => !excluded.has(c.id)),
    personal,
    commands: o.commands ? d.commands.filter((c) => !c.builtin) : [],
  };
}

export function buildPack(d: AppData, s: Secrets, o: ExportOpts): Pack {
  const project = d.projects.find((p) => p.id === o.projectId);
  if (!project) throw new Error('项目不存在');
  const envs = d.envs.filter((e) => e.projectId === o.projectId && o.envIds.includes(e.id));
  if (!envs.length) throw new Error('至少选一个环境');
  const plan = planExport(d, { ...o, envIds: envs.map((e) => e.id) });
  const envName = (id: string) => envs.find((e) => e.id === id)?.name ?? '';
  // A cert whose content is missing from the vault can't be exported; skip it instead of failing.
  const skipped: { name: string; reason: string }[] = [];
  const certs = plan.certs.filter((c) => {
    if (s.get('certs', c.id)) return true;
    skipped.push({ name: c.name, reason: '证书内容丢失' });
    return false;
  });
  const keepCert = new Set(certs.map((c) => c.id));
  const packIds = new Set([...plan.conns, ...plan.jumps].map((c) => c.id));
  const conn = (c: Connection, inPack: boolean): PackConn => {
    const { lastUsedAt: _u, ...rest } = c;
    // Drop jump hosts that no longer exist so the importer never sees a dangling id.
    const x: PackConn = { ...rest, jumpChain: c.jumpChain.filter((j) => packIds.has(j)), envName: inPack ? envName(c.envId) : '' };
    // Drop references to certs that are not in the pack, so the importer doesn't point at nothing.
    if (x.keyId && !keepCert.has(x.keyId)) x.keyId = undefined;
    if (x.tls) x.tls = { ...x.tls, caId: keep(x.tls.caId), certId: keep(x.tls.certId), keyId: keep(x.tls.keyId) };
    if (o.secrets) { const pw = s.get('passwords', c.id); if (pw) x.password = pw; }
    return x;
  };
  const keep = (id?: string) => (id && keepCert.has(id) ? id : undefined);
  return {
    format: PACK_FORMAT,
    version: PACK_VERSION,
    exportedAt: Date.now(),
    exportedBy: o.exportedBy,
    project: { name: project.name, code: project.code, ...(project.note ? { note: project.note } : {}) },
    envs: envs.map((e) => ({ name: e.name, kind: e.kind })),
    conns: [...plan.conns.map((c) => conn(c, true)), ...plan.jumps.map((c) => conn(c, false))],
    certs: certs.map((c) => {
      const pc: PackCert = { ...c, pem: s.get('certs', c.id)!, envName: c.envId ? envName(c.envId) : '' };
      if (o.secrets) { const pp = s.get('passphrases', c.id); if (pp) pc.passphrase = pp; }
      return pc;
    }),
    commands: plan.commands.map(({ id: _i, ...rest }) => ({ ...rest, favorite: false })),
    // Web consoles of the exported envs; ipFrom points at a connection by its pack id (same as conns).
    consoles: (d.consoles ?? []).filter((c) => envs.some((e) => e.id === c.envId)).map(({ id: _i, envId, ...rest }) => ({ ...rest, envName: envName(envId) })),
    skipped: skipped.length ? skipped : undefined,
  };
}

export function sealPack(p: Pack, passphrase: string): Buffer {
  if (!passphrase || passphrase.length < 8) throw new Error('导出口令至少 8 位');
  return encrypt(JSON.stringify(p), passphrase);
}

export function openPack(blob: Buffer, passphrase: string): Pack {
  let text: string;
  try { text = decrypt(blob, passphrase); } catch (e: any) {
    throw new Error(/不是 ShellDeck/.test(e.message) ? '这不是 ShellDeck 项目包' : '口令不对，或文件已损坏');
  }
  const p = JSON.parse(text) as Pack;
  if (p.format !== PACK_FORMAT) throw new Error('这不是 ShellDeck 项目包');
  if (p.version > PACK_VERSION) throw new Error('项目包来自更新版本的 ShellDeck，请先升级');
  if (!Array.isArray(p.conns) || !Array.isArray(p.envs) || !Array.isArray(p.certs)) throw new Error('项目包内容不完整');
  return p;
}

// ---------------- import preview ----------------

export type RowStatus = 'new' | 'same' | 'diff' | 'reuse';
export interface PreviewRow {
  /** Pack connection id (or cert id for cert rows). */
  key: string;
  kind: 'conn' | 'jump' | 'cert';
  envName: string;
  name: string;
  type?: string;
  addr?: string;
  status: RowStatus;
  /** Human-readable differences for status 'diff'. */
  diffs?: string[];
  /** Local id the row matches (for same/diff/reuse). */
  localId?: string;
}
export interface Preview {
  exportedBy: string;
  exportedAt: number;
  project: string;
  /** Code in the pack ('' for packs from before v0.21). */
  projectCode: string;
  /** Local project the rows were compared against (the target, or the auto match). */
  localProjectId?: string;
  /**
   * How the auto match was found: 'code' (same code: safe to merge), 'name' (old pack, matched by name),
   * 'name-conflict' (same name but a different code: ask; nothing auto-merged), or none.
   */
  match?: 'code' | 'name' | 'name-conflict';
  /** For 'name-conflict': the same-name local project and its code. */
  sameName?: { id: string; code: string };
  /** A local project already using the pack's code under another name (pack code would clash). */
  codeTaken?: { id: string; name: string };
  rows: PreviewRow[];
  commands: number;
}

/** Find the local project a pack belongs to. See Preview.match. */
export function matchProject(d: AppData, p: Pack): Pick<Preview, 'localProjectId' | 'match' | 'sameName'> {
  const code = p.project.code?.toUpperCase();
  if (code) {
    const byCode = d.projects.find((x) => x.code === code);
    if (byCode) return { localProjectId: byCode.id, match: 'code' };
    const byName = d.projects.find((x) => x.name === p.project.name);
    if (byName) return { match: 'name-conflict', sameName: { id: byName.id, code: byName.code } };
    return {};
  }
  const byName = d.projects.find((x) => x.name === p.project.name);
  return byName ? { localProjectId: byName.id, match: 'name' } : {};
}

const addrOf = (c: { type: string; host: string; port: number; username?: string }) =>
  `${c.username && (c.type === 'ssh') ? c.username + '@' : ''}${c.host}:${c.port}`;

/** Fields compared to decide whether a connection differs (non-secret settings). */
const CMP: (keyof Connection)[] = ['type', 'host', 'port', 'username', 'authMethod', 'readOnly', 'confirmDanger', 'database'];
const LABEL: Partial<Record<keyof Connection, string>> = { type: '类型', host: '地址', port: '端口', username: '用户名', authMethod: '认证方式', readOnly: '只读', confirmDanger: '危险确认', database: '数据库' };
const show = (v: unknown) => (v === undefined || v === '' ? '空' : String(v));

/**
 * target: a local project id to merge into; null = import as a new project (nothing to compare
 * except shared jump hosts and certs); undefined = auto-pick the local project with the same name.
 */
export function previewImport(d: AppData, s: Secrets, p: Pack, target?: string | null): Preview {
  const auto = matchProject(d, p);
  const proj = target === null ? undefined
    : target ? d.projects.find((x) => x.id === target)
    : auto.localProjectId ? d.projects.find((x) => x.id === auto.localProjectId) : undefined;
  const localEnvs = proj ? d.envs.filter((e) => e.projectId === proj.id) : [];
  const rows: PreviewRow[] = [];
  for (const c of p.conns) {
    const isJump = !c.envName;
    let local: Connection | undefined;
    if (isJump) {
      // Jump hosts from other projects: reuse any local SSH connection with the same address and user.
      local = d.connections.find((x) => x.type === 'ssh' && x.host === c.host && x.port === c.port && (x.username ?? '') === (c.username ?? ''));
    } else {
      const env = localEnvs.find((e) => e.name === c.envName);
      local = env && d.connections.find((x) => x.envId === env.id && x.name === c.name);
    }
    const row: PreviewRow = { key: c.id, kind: isJump ? 'jump' : 'conn', envName: c.envName, name: c.name, type: c.type, addr: addrOf(c), status: 'new' };
    if (local) {
      row.localId = local.id;
      if (isJump) row.status = 'reuse';
      else {
        const diffs = CMP.filter((k) => (local as any)[k] !== (c as any)[k] && !(local[k] === undefined && !c[k as keyof PackConn]))
          .map((k) => k === 'host' ? `地址 ${show(local![k])} → ${show(c[k])}` : `${LABEL[k]} ${show(local![k])} → ${show((c as any)[k])}`);
        if (local.jumpChain.length !== c.jumpChain.length) diffs.push(`跳板 ${local.jumpChain.length} 个 → ${c.jumpChain.length} 个`);
        const tlsSig = (t?: Connection['tls']) => (t?.enabled ? `${t.verify}|${!!t.caId}|${!!t.certId}|${!!t.keyId}` : 'off');
        if (tlsSig(local.tls) !== tlsSig(c.tls)) diffs.push(c.tls?.enabled ? (local.tls?.enabled ? 'TLS 设置不同' : '包里开了 TLS') : '包里没开 TLS');
        if (!!local.keyId !== !!c.keyId && c.authMethod === 'key') diffs.push(c.keyId ? '包里带了私钥' : '包里没带私钥');
        for (const k of ['redis', 'kafka', 'es', 'zk', 'nacos'] as const) {
          if (JSON.stringify(local[k] ?? null) !== JSON.stringify(c[k] ?? null)) diffs.push(`${k === 'es' ? 'ES' : k[0].toUpperCase() + k.slice(1)} 设置不同`);
        }
        if (c.password !== undefined && c.password !== (s.get('passwords', local.id) ?? '')) diffs.push('密码不同');
        row.status = diffs.length ? 'diff' : 'same';
        if (diffs.length) row.diffs = diffs;
      }
    }
    rows.push(row);
  }
  const localFp = new Map<string, string>();
  for (const c of d.certs) { const pem = c.fingerprint ? undefined : s.get('certs', c.id); localFp.set(c.fingerprint ?? (pem ? fingerprintPem(pem) : ''), c.id); }
  for (const c of p.certs) {
    const hit = localFp.get(fingerprintPem(c.pem));
    rows.push({ key: c.id, kind: 'cert', envName: c.envName, name: c.name, type: c.kind, status: hit ? 'reuse' : 'new', localId: hit });
  }
  const code = p.project.code?.toUpperCase() ?? '';
  const taken = code ? d.projects.find((x) => x.code === code && x.id !== proj?.id) : undefined;
  return {
    exportedBy: p.exportedBy, exportedAt: p.exportedAt, project: p.project.name, projectCode: code,
    localProjectId: proj?.id, match: target === undefined ? auto.match : undefined, sameName: auto.sameName,
    codeTaken: taken && target === null ? { id: taken.id, name: taken.name } : undefined,
    rows, commands: p.commands?.length ?? 0,
  };
}

// ---------------- apply ----------------

export interface ApplyChoice {
  /** Pack ids (conns and certs) the user ticked. */
  picked: string[];
  /** For rows with status 'diff': pack conn ids to overwrite; the rest keep the local version. */
  overwrite: string[];
  /** Existing local project to merge into; undefined = create a new project. */
  targetProjectId?: string;
  /** Name for a new project (defaults to the pack's project name). */
  newProjectName?: string;
  commands: boolean;
}

export interface Sink {
  data: AppData;
  get(kind: keyof Vault, id: string): string | undefined;
  set(kind: keyof Vault, id: string, v: string | undefined): void;
  save(): void;
}

/** Apply a pack. Mutates `sink.data` and writes secrets; returns counts. */
export function applyPack(sink: Sink, p: Pack, ch: ApplyChoice) {
  const d = sink.data;
  const prev = previewImport(d, sink, p, ch.targetProjectId ?? null);
  const picked = new Set(ch.picked);
  const overwrite = new Set(ch.overwrite);
  const byKey = new Map(prev.rows.map((r) => [r.key, r]));

  // Project + environments (by name; create any env the pack has but the project lacks).
  let projectId = ch.targetProjectId;
  if (projectId && !d.projects.some((x) => x.id === projectId)) throw new Error('目标项目不存在');
  if (!projectId) {
    projectId = randomUUID();
    let name = (ch.newProjectName ?? p.project.name).trim() || p.project.name;
    if (d.projects.some((x) => x.name === name)) name = `${name}（导入）`;
    // Keep the pack's code when it's free and valid; otherwise suggest one, unconfirmed so the user can fix it.
    const packCode = p.project.code ? normalizeCode(p.project.code) : '';
    const usable = packCode && !codeProblem(packCode) && !d.projects.some((x) => x.code === packCode);
    const code = usable ? packCode : suggestCode(name, d.projects.map((x) => x.code), new Date(), false);
    d.projects.push({ id: projectId, name, owner: 'personal', code, codeConfirmed: !!usable, note: p.project.note, createdAt: Date.now() });
  }
  const envId = new Map<string, string>();
  for (const e of p.envs) {
    let env = d.envs.find((x) => x.projectId === projectId && x.name === e.name);
    if (!env) { env = { id: randomUUID(), projectId: projectId!, name: e.name, kind: e.kind }; d.envs.push(env); }
    envId.set(e.name, env.id);
  }

  // Certs first so connections can reference them. Map pack cert id -> local id.
  const certId = new Map<string, string>();
  let certsAdded = 0;
  for (const c of p.certs) {
    const r = byKey.get(c.id)!;
    if (r.status === 'reuse') { certId.set(c.id, r.localId!); continue; }
    if (!picked.has(c.id)) continue;
    const id = randomUUID();
    const { pem, passphrase, envName, ...meta } = c;
    d.certs.push({ ...meta, id, envId: envName ? envId.get(envName) : undefined, fingerprint: fingerprintPem(pem), createdAt: Date.now() });
    sink.set('certs', id, pem.trim() + '\n');
    if (passphrase) sink.set('passphrases', id, passphrase);
    certId.set(c.id, id);
    certsAdded++;
  }

  // Connections: first assign local ids (jump chains may point at each other), then write.
  const connId = new Map<string, string>();
  for (const c of p.conns) {
    const r = byKey.get(c.id)!;
    if (r.status === 'reuse' || r.status === 'same') connId.set(c.id, r.localId!);
    else if (r.status === 'diff') connId.set(c.id, r.localId!);
    else if (picked.has(c.id) || (r.kind === 'jump')) connId.set(c.id, randomUUID());
  }
  // A picked connection needs its jump hosts (and theirs, transitively) even if unticked.
  const needJump = new Set<string>();
  const queue = p.conns.filter((c) => picked.has(c.id)).flatMap((c) => c.jumpChain);
  while (queue.length) {
    const j = queue.shift()!;
    if (needJump.has(j)) continue;
    needJump.add(j);
    queue.push(...(p.conns.find((c) => c.id === j)?.jumpChain ?? []));
  }

  const mapCert = (id?: string) => (id ? certId.get(id) : undefined);
  let added = 0, updated = 0, kept = 0;
  for (const c of p.conns) {
    const r = byKey.get(c.id)!;
    const isJump = r.kind === 'jump';
    if (r.status === 'reuse' || r.status === 'same') continue;
    if (r.status === 'diff') {
      if (!picked.has(c.id) || !overwrite.has(c.id)) { kept++; continue; }
    } else if (!picked.has(c.id) && !(isJump && needJump.has(c.id))) continue;

    const id = connId.get(c.id)!;
    const { envName, password, ...rest } = c;
    // Jump hosts from other projects land in the first environment of the imported project.
    const target = isJump ? (envId.get(p.envs[0].name)!) : envId.get(envName)!;
    const conn: Connection = {
      ...rest,
      id,
      envId: r.status === 'diff' ? d.connections.find((x) => x.id === id)!.envId : target,
      jumpChain: c.jumpChain.map((j) => connId.get(j)).filter((x): x is string => !!x),
      keyId: mapCert(c.keyId),
      tls: c.tls ? { ...c.tls, caId: mapCert(c.tls.caId), certId: mapCert(c.tls.certId), keyId: mapCert(c.tls.keyId) } : undefined,
      createdAt: Date.now(),
    };
    if (r.status === 'diff') {
      const cur = d.connections.find((x) => x.id === id)!;
      Object.assign(cur, { ...conn, createdAt: cur.createdAt, lastUsedAt: cur.lastUsedAt });
      updated++;
    } else { d.connections.push(conn); added++; }
    if (password !== undefined) sink.set('passwords', id, password);
  }

  let cmds = 0;
  if (ch.commands) {
    for (const c of p.commands ?? []) {
      if (d.commands.some((x) => x.title === c.title && x.body === c.body)) continue;
      d.commands.push({ ...c, id: randomUUID(), builtin: false });
      cmds++;
    }
  }
  // Web consoles: add to the matching env unless one with the same name is already there.
  let consoles = 0;
  for (const c of p.consoles ?? []) {
    const env = envId.get(c.envName);
    if (!env) continue;
    d.consoles ??= [];
    if (d.consoles.some((x) => x.envId === env && x.name === c.name)) continue;
    const { envName: _e, ipFrom, ...rest } = c;
    d.consoles.push({ ...rest, id: randomUUID(), envId: env, ipFrom: ipFrom ? connId.get(ipFrom) : undefined });
    consoles++;
  }
  sink.save();
  return { projectId, added, updated, kept, certsAdded, commands: cmds, consoles };
}
