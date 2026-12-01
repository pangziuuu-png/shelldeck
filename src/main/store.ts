import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppData, Vault } from './types';
import { encrypt, decrypt } from './crypto';
import { builtinCommands } from './commands';
import { suggestCode } from './projcode';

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

  private saveVault() {
    if (!this.vault || !this.master) return;
    atomicWrite(this.vaultFile, encrypt(JSON.stringify(this.vault), this.master));
  }

  getSecret(kind: keyof Vault, id: string): string | undefined {
    return this.requireVault()[kind][id];
  }

  setSecret(kind: keyof Vault, id: string, value: string | undefined) {
    const v = this.requireVault();
    if (value === undefined || value === '') delete v[kind][id];
    else v[kind][id] = value;
    this.saveVault();
  }

  removeSecrets(id: string) {
    const v = this.requireVault();
    delete v.passwords[id];
    delete v.passphrases[id];
    delete v.certs[id];
    this.saveVault();
  }

  addHistory(item: Omit<import('./types').HistoryItem, 'id' | 'at'>) {
    const text = item.text.trim();
    if (!text) return;
    this.data.history.push({ ...item, text, id: randomUUID(), at: Date.now() });
    this.save();
  }
}
