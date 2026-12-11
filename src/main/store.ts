import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppData, Vault } from './types';
import { encrypt, decrypt } from './crypto';
import { builtinCommands } from './commands';
import { suggestCode } from './projcode';
import { ProjectSecretLocked, secretIdsOf, isApiVarOf, takeSecrets, putSecrets } from './projectlock';

const HISTORY_LIMIT = 5000;

function emptyData(): AppData {
  return {
    version: 1,
    projects: [],
    envs: [],
    connections: [],
    certs: [],
    commands: builtinCommands(),
    history: [],
    openTabs: [],
  };
}

function emptyVault(): Vault {
  return { passwords: {}, passphrases: {}, certs: {} };
}

/** Writes via temp file + rename so a crash never leaves a half-written file. */
function atomicWrite(file: string, data: string | Buffer) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, data);
  fs.renameSync(tmp, file);
}

export class Store {
  data: AppData = emptyData();
  private vault: Vault | null = null;
  private master: string | null = null;
  readonly dataFile: string;
  readonly vaultFile: string;

  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.dataFile = path.join(dir, 'data.json');
    this.vaultFile = path.join(dir, 'vault.bin');
    if (fs.existsSync(this.dataFile)) {
      const loaded = JSON.parse(fs.readFileSync(this.dataFile, 'utf8')) as AppData;
      this.data = { ...emptyData(), ...loaded };
      this.mergeBuiltinCommands();
      this.backfillProjectCodes();
    }
  }

  /** Projects from before v0.21 have no code: suggest one (initials, no date), unconfirmed. */
  private backfillProjectCodes() {
    const taken = new Set(this.data.projects.filter((p) => p.code).map((p) => p.code));
    let changed = false;
    for (const p of this.data.projects) {
      if (p.code) continue;
      p.code = suggestCode(p.name, taken, new Date(), false);
      p.codeConfirmed = false;
      taken.add(p.code);
      changed = true;
    }
    if (changed && this.data.projects.length) atomicWrite(this.dataFile, JSON.stringify(this.data, null, 2));
  }

  /**
   * Built-in commands always come from the current version: new ones are added, changed ones are
   * updated (only the user's ★ is kept, built-ins can't be edited), and ones a newer version
   * dropped are removed. Before 0.38.4 only new ids were added, so a corrected built-in never
   * reached existing users. User commands are never touched.
   */
  private mergeBuiltinCommands() {
    const fresh = builtinCommands();
    const ids = new Set(fresh.map((c) => c.id));
    const fav = new Map(this.data.commands.filter((c) => c.builtin).map((c) => [c.id, c.favorite]));
    const user = this.data.commands.filter((c) => !c.builtin && !ids.has(c.id));
    this.data.commands = [...fresh.map((c) => ({ ...c, favorite: fav.get(c.id) ?? false })), ...user];
  }

  get hasVault() {
    return fs.existsSync(this.vaultFile);
  }
  get unlocked() {
    return this.vault !== null;
  }

  /** First run creates the vault; later runs must supply the same password. */
  unlock(password: string) {
    if (!password) throw new Error('主密码不能为空');
    if (this.hasVault) {
      this.vault = { ...emptyVault(), ...JSON.parse(decrypt(fs.readFileSync(this.vaultFile), password)) };
    } else {
      if (password.length < 6) throw new Error('主密码至少 6 位');
      this.vault = emptyVault();
      this.master = password;
      this.saveVault();
    }
    this.master = password;
  }

  lock() {
    for (const pid of [...this.openProjects.keys()]) this.lockProject(pid);
    this.oneTime.clear();
    this.vault = null;
    this.master = null;
  }

  private requireVault(): Vault {
    if (!this.vault) throw new Error('请先解锁');
    return this.vault;
  }

  save() {
    if (this.data.history.length > HISTORY_LIMIT) {
      this.data.history = this.data.history.slice(-HISTORY_LIMIT);
    }
    atomicWrite(this.dataFile, JSON.stringify(this.data, null, 2));
  }

  /**
   * Unlocked projects' secrets are in memory next to the normal ones; they must never be written
   * into the master-password vault in the clear, so they're taken out of the copy that gets saved
   * (their encrypted blob in `locked` is what's on disk).
   */
  private saveVault() {
    if (!this.vault || !this.master) return;
    const disk: Vault = { passwords: { ...this.vault.passwords }, passphrases: { ...this.vault.passphrases }, certs: { ...this.vault.certs }, locked: { ...(this.vault.locked ?? {}) },
      ...(this.vault.notes ? { notes: this.vault.notes } : {}) };
    // An open project's blob is re-encrypted from its current secrets, so a password added or
    // changed while it's unlocked survives a crash before it's locked again.
    for (const [pid, pw] of this.openProjects) {
      const own = takeSecrets(disk, this.data, pid);
      disk.locked![pid] = encrypt(JSON.stringify(own), pw).toString('base64');
    }
    if (this.vault.locked) this.vault.locked = { ...disk.locked };
    atomicWrite(this.vaultFile, encrypt(JSON.stringify(disk), this.master));
  }

  // ---- project lock (projectlock.ts) ----
  /** Unlocked locked-projects: projectId -> project password (kept to re-encrypt on change). */
  private openProjects = new Map<string, string>();
  /** One-time passwords for 每次连接时输入 connections: connection id -> password, memory only. */
  private oneTime = new Map<string, string>();

  /** Project that owns a secret id, if that project is locked right now. */
  private lockedOwner(id: string) {
    const v = this.vault;
    if (!v?.locked) return undefined;
    for (const pid of Object.keys(v.locked)) {
      if (this.openProjects.has(pid)) continue;
      if (isApiVarOf(id, pid) || secretIdsOf(this.data, pid).has(id)) return this.data.projects.find((p) => p.id === pid);
    }
    return undefined;
  }
  projectLocked(projectId: string) {
    return !!this.vault?.locked?.[projectId] && !this.openProjects.has(projectId);
  }
  hasProjectLock(projectId: string) {
    return !!this.vault?.locked?.[projectId];
  }
  /** Set a project password: move its secrets into their own encrypted blob. Stays unlocked. */
  setProjectLock(projectId: string, password: string) {
    const v = this.requireVault();
    if (v.locked?.[projectId]) throw new Error('这个项目已经设置了项目锁');
    if (!password || password.length < 4) throw new Error('项目密码至少 4 位');
    const own = takeSecrets(v, this.data, projectId);
    v.locked = { ...(v.locked ?? {}), [projectId]: encrypt(JSON.stringify(own), password).toString('base64') };
    putSecrets(v, own); // still unlocked: keep them readable in memory
    this.openProjects.set(projectId, password);
    this.saveVault();
  }
  unlockProject(projectId: string, password: string) {
    const v = this.requireVault();
    const blob = v.locked?.[projectId];
    if (!blob) return;
    if (this.openProjects.has(projectId)) return;
    let s: Vault;
    try { s = JSON.parse(decrypt(Buffer.from(blob, 'base64'), password)); } catch { throw new Error('项目密码错误'); }
    putSecrets(v, s);
    this.openProjects.set(projectId, password);
  }
  /** Lock again: re-encrypt current secrets (they may have changed while open), drop them from memory. */
  lockProject(projectId: string) {
    const v = this.vault;
    const pw = this.openProjects.get(projectId);
    if (!v || !v.locked?.[projectId] || pw === undefined) return;
    const own = takeSecrets(v, this.data, projectId);
    v.locked[projectId] = encrypt(JSON.stringify(own), pw).toString('base64');
    this.openProjects.delete(projectId);
    this.saveVault();
  }
  /** Remove the project lock (must be unlocked): secrets go back into the normal vault. */
  removeProjectLock(projectId: string, password: string) {
    const v = this.requireVault();
    if (!v.locked?.[projectId]) return;
    this.unlockProject(projectId, password);
    if (this.openProjects.get(projectId) !== password) throw new Error('项目密码错误');
    delete v.locked[projectId];
    this.openProjects.delete(projectId);
    this.saveVault();
  }
  /** Project deleted: forget its lock entry. */
  dropProjectLock(projectId: string) {
    if (this.vault?.locked?.[projectId]) { delete this.vault.locked[projectId]; this.openProjects.delete(projectId); this.saveVault(); }
  }
  setOneTime(id: string, password: string | undefined) {
    if (password === undefined) this.oneTime.delete(id); else this.oneTime.set(id, password);
  }

  getSecret(kind: keyof Vault, id: string): string | undefined {
    if (kind === 'locked') return undefined;
    const v = this.requireVault();
    if (kind === 'passwords' && this.oneTime.has(id)) return this.oneTime.get(id);
    const p = this.lockedOwner(id);
    if (p) throw new ProjectSecretLocked(p.id, p.name);
    return (v[kind] as Record<string, string>)[id];
  }

  setSecret(kind: keyof Vault, id: string, value: string | undefined) {
    if (kind === 'locked') return;
    const v = this.requireVault();
    const p = this.lockedOwner(id);
    if (p) throw new ProjectSecretLocked(p.id, p.name);
    const m = v[kind] as Record<string, string>;
    if (value === undefined || value === '') delete m[id];
    else m[id] = value;
    this.saveVault();
  }

  removeSecrets(id: string) {
    const v = this.requireVault();
    delete v.passwords[id];
    delete v.passphrases[id];
    delete v.certs[id];
    this.oneTime.delete(id);
    this.saveVault();
  }

  /** 备忘录: kept in the encrypted vault (see Vault.notes). */
  get notes(): import('./types').Note[] {
    return this.requireVault().notes ?? [];
  }
  setNotes(notes: import('./types').Note[]) {
    this.requireVault().notes = notes;
    this.saveVault();
  }

  addHistory(item: Omit<import('./types').HistoryItem, 'id' | 'at'>) {
    const text = item.text.trim();
    if (!text) return;
    this.data.history.push({ ...item, text, id: randomUUID(), at: Date.now() });
    this.save();
  }
}
