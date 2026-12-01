import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { builtinCommands, commandVars } from '../commands';
import { Store } from '../store';

const CATS = new Set(['linux', 'tcpdump', 'docker', 'k8s', 'k3s', 'redis', 'sql', 'kafka', 'es', 'zk', 'nacos']);

test('built-in commands: unique ids, known categories, non-empty', () => {
  const all = builtinCommands();
  assert.equal(new Set(all.map((c) => c.id)).size, all.length, 'ids are unique');
  for (const c of all) {
    assert.ok(CATS.has(c.category), `${c.id}: category ${c.category}`);
    assert.ok(c.title.trim() && c.body.trim(), c.id);
  }
  for (const k of ['docker', 'k8s', 'k3s']) assert.ok(all.filter((c) => c.category === k).length >= 15, `${k} has a useful set`);
  assert.ok(all.some((c) => c.category === 'docker' && c.body.includes('docker compose')), 'compose commands');
});

test('built-in commands that delete or prune say so in the title', () => {
  const risky = /\b(prune|rmi|delete|down)\b/;
  for (const c of builtinCommands().filter((c) => ['docker', 'k8s', 'k3s'].includes(c.category))) {
    if (risky.test(c.body)) assert.match(c.title, /删除|清理/, `${c.id}: ${c.body}`);
  }
});

test('variables in the new commands are plain names the picker can fill', () => {
  for (const c of builtinCommands()) for (const v of commandVars(c.body)) assert.match(v, /^[a-zA-Z_]\w*$/, c.id);
  assert.deepEqual(commandVars(builtinCommands().find((c) => c.id === 'b-k8s-logs')!.body), ['pod', 'ns']);
});

test('built-ins never take a password on the command line (it would land in history)', () => {
  for (const c of builtinCommands()) {
    // ${secret} in b-k8s-secret is the name of a Kubernetes Secret object, not a password.
    for (const v of commandVars(c.body)) assert.doesNotMatch(v, /pass|pwd/i, `${c.id}: \${${v}}`);
    assert.doesNotMatch(c.body, /acsAdmin@|-p\s*'[^$]|-a\s+"[^$]/, `${c.id} has a literal password`);
  }
});

test('${dir} only means a local directory (the SSH tab fills it with the current directory)', () => {
  // weed shell paths and deploy dirs must use their own names, or the cwd gets filled in silently.
  for (const c of builtinCommands().filter((c) => commandVars(c.body).includes('dir'))) {
    assert.doesNotMatch(c.body, /fs\.(ls|rm)|es-export-csv/, c.id);
  }
});

test('a corrected built-in reaches existing users; ★ is kept; dropped built-ins go away', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-cmd-'));
  const s = new Store(d);
  const old = s.data.commands.find((c) => c.id === 'b-k3s-e-health')!;
  old.body = 'curl -u elastic:${es_pass} old';
  old.favorite = true;
  s.data.commands.push({ id: 'b-gone', category: 'linux', title: 'old', body: 'x', favorite: false, builtin: true, owner: 'shared' } as any);
  fs.writeFileSync(path.join(d, 'data.json'), JSON.stringify(s.data));
  const again = new Store(d);
  const now = again.data.commands.find((c) => c.id === 'b-k3s-e-health')!;
  assert.doesNotMatch(now.body, /es_pass/);
  assert.equal(now.favorite, true);
  assert.equal(again.data.commands.find((c) => c.id === 'b-gone'), undefined);
  assert.equal(again.data.commands.filter((c) => c.id === 'b-k3s-e-health').length, 1);
});

test('an existing data file gets the new built-ins on load; user commands are kept', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-cmd-'));
  const s = new Store(d);
  s.data.commands = [{ id: 'u1', category: 'linux', title: 'mine', body: 'ls', favorite: true, builtin: false, owner: 'personal' } as any];
  fs.writeFileSync(path.join(d, 'data.json'), JSON.stringify(s.data));
  const again = new Store(d);
  assert.ok(again.data.commands.some((c) => c.id === 'u1'));
  assert.ok(again.data.commands.some((c) => c.id === 'b-k3s-nodes'));
  assert.ok(again.data.commands.some((c) => c.id === 'b-compose-ps'));
});
