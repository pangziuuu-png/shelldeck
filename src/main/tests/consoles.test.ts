import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import { AppData, Connection } from '../types';
import { BUILTIN_TEMPLATES, templates, saveTemplate, deleteTemplate, resetTemplates, templateUrl, resolve, saveEntry, deleteEntry, pruneEntries, probe, ipSource, siblingEntries, saveEntryEverywhere } from '../consoles';

function data(): AppData {
  return {
    version: 1,
    projects: [{ id: 'p', name: 'liteaiss', owner: 'personal', code: 'LITEAISS', codeConfirmed: true }],
    envs: [
      { id: 'prod', projectId: 'p', name: '生产', kind: 'prod' },
      { id: 'test', projectId: 'p', name: '测试', kind: 'test' },
      { id: 'dev', projectId: 'p', name: '开发', kind: 'dev' },
    ],
    connections: [],
    certs: [], commands: [], history: [], openTabs: [],
  };
}
const ssh = (id: string, envId: string, host: string): Connection => ({ id, envId, name: id, type: 'ssh', host, port: 22, jumpChain: [], readOnly: false, confirmDanger: true, owner: 'personal', createdAt: 0 });

test('templates: built-ins until edited; edits (port, delete) persist and replace the built-ins', () => {
  const d = data();
  assert.equal(templates(d).length, BUILTIN_TEMPLATES.length);
  assert.equal(d.consoleTemplates, undefined);
  // Change Nacos port: from now on the template uses the user's port.
  const nacos = templates(d).find((t) => t.key === 'nacos')!;
  saveTemplate(d, { ...nacos, port: 18848 });
  assert.equal(templates(d).find((t) => t.key === 'nacos')!.port, 18848);
  assert.equal(BUILTIN_TEMPLATES.find((t) => t.key === 'nacos')!.port, 8848, 'built-in constant untouched');
  // Delete one the user doesn't need.
  deleteTemplate(d, 'skywalking');
  assert.ok(!templates(d).some((t) => t.key === 'skywalking'));
  // A newly shipped built-in must not resurrect the deleted one: the user's list is authoritative.
  assert.ok(Array.isArray(d.consoleTemplates));
  // User-defined template.
  const list = saveTemplate(d, { key: '', name: 'Sentinel', port: 8858, path: '' });
  const s = list.find((t) => t.name === 'Sentinel')!;
  assert.match(s.key, /^u-/);
  assert.equal(s.abbr, 'SE');
  // Validation.
  assert.throws(() => saveTemplate(d, { key: '', name: 'x', port: 70000, path: '' }), /端口/);
  assert.throws(() => saveTemplate(d, { key: '', name: 'x', port: 80, path: 'nacos' }), /\//);
  // Explicit reset brings the shipped list back.
  resetTemplates(d);
  assert.equal(templates(d).find((t) => t.key === 'nacos')!.port, 8848);
  assert.equal(templateUrl({ port: 8848, path: '/nacos' }), 'http://{ip}:8848/nacos');
});

test('{ip} resolves from the env SSH; pinned ipFrom wins; changing the SSH IP moves every console', () => {
  const d = data();
  d.connections.push(ssh('a', 'test', '172.16.28.131'), ssh('b', 'test', '172.16.28.132'));
  const [e] = saveEntry(d, { id: '', envId: 'test', name: 'Nacos', url: 'http://{ip}:8848/nacos' });
  assert.deepEqual([resolve(d, e).url, resolve(d, e).host, resolve(d, e).port], ['http://172.16.28.131:8848/nacos', '172.16.28.131', 8848]);
  e.ipFrom = 'b';
  assert.equal(resolve(d, e).url, 'http://172.16.28.132:8848/nacos');
  // New site: edit the SSH host once.
  d.connections[1].host = '10.20.1.5';
  assert.equal(resolve(d, e).url, 'http://10.20.1.5:8848/nacos');
  // Pinned SSH deleted -> falls back to the env's first SSH.
  d.connections.splice(1, 1);
  assert.equal(ipSource(d, e)!.id, 'a');
  // No SSH at all -> a clear problem, no URL.
  const [x] = saveEntry(d, { id: '', envId: 'dev', name: 'Nacos', url: 'http://{ip}:8848/nacos' });
  assert.match(resolve(d, x).problem!, /SSH/);
  // Fixed address without {ip} works without SSH; https default port.
  const [f] = saveEntry(d, { id: '', envId: 'dev', name: 'Docs', url: 'https://docs.example.com/x' });
  assert.equal(resolve(d, f).port, 443);
});

test('add to all envs: each env gets its own copy, existing same-name entries are skipped', () => {
  const d = data();
  d.connections.push(ssh('p1', 'prod', '172.16.28.9'), ssh('t1', 'test', '172.16.28.131'));
  saveEntry(d, { id: '', envId: 'prod', name: 'PowerJob', url: 'http://{ip}:7700' });
  const added = saveEntry(d, { id: '', envId: 'test', name: 'PowerJob', url: 'http://{ip}:7700', ipFrom: 't1' }, ['prod', 'dev']);
  assert.deepEqual(added.map((x) => x.envId), ['test', 'dev']);
  assert.equal(d.consoles!.filter((x) => x.envId === 'prod').length, 1);
  assert.equal(added[1].ipFrom, undefined, 'copies use their own env SSH');
  assert.equal(resolve(d, d.consoles!.find((x) => x.envId === 'prod')!).url, 'http://172.16.28.9:7700');
});

test('validation, delete and prune', () => {
  const d = data();
  assert.throws(() => saveEntry(d, { id: '', envId: 'test', name: 'x', url: 'ftp://{ip}/' }), /http/);
  assert.throws(() => saveEntry(d, { id: '', envId: 'test', name: 'x', url: 'not a url' }), /格式/);
  assert.throws(() => saveEntry(d, { id: '', envId: 'nope', name: 'x', url: 'http://{ip}' }), /环境/);
  const [e] = saveEntry(d, { id: '', envId: 'test', name: 'x', url: 'http://{ip}:1' });
  deleteEntry(d, e.id);
  assert.equal(d.consoles!.length, 0);
  saveEntry(d, { id: '', envId: 'test', name: 'x', url: 'http://{ip}:1' });
  d.envs = d.envs.filter((x) => x.id !== 'test');
  pruneEntries(d);
  assert.equal(d.consoles!.length, 0);
});

test('probe: TCP connect only', async () => {
  const srv = net.createServer((s) => s.end());
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  const ok = await probe('127.0.0.1', port);
  assert.equal(ok.ok, true);
  srv.close();
  const bad = await probe('127.0.0.1', port, 1000);
  assert.equal(bad.ok, false);
});

test('edit everywhere: copies in the other envs get the new name / url / note / viaJump; IP source stays', () => {
  const d = data();
  d.connections = [ssh('s1', 'prod', '10.0.0.1'), ssh('s2', 'test', '10.0.1.1'), ssh('s2b', 'test', '10.0.1.2'), ssh('s3', 'dev', '10.0.2.1')];
  const added = saveEntry(d, { id: '', envId: 'prod', name: 'Nacos', url: 'http://{ip}:8848/nacos' }, ['test', 'dev']);
  assert.equal(added.length, 3);
  const testCopy = d.consoles!.find((x) => x.envId === 'test')!;
  testCopy.ipFrom = 's2b'; // pinned to the second SSH in 测试
  // Another project's Nacos must not be touched.
  d.projects.push({ id: 'p2', name: 'other', owner: 'personal', code: 'O', codeConfirmed: true });
  d.envs.push({ id: 'x', projectId: 'p2', name: '生产', kind: 'prod' });
  saveEntry(d, { id: '', envId: 'x', name: 'Nacos', url: 'http://{ip}:8848/nacos' });

  const main = added[0];
  const sibs = siblingEntries(d, main.id);
  assert.deepEqual(sibs.map((x) => x.envId).sort(), ['dev', 'test']);
  const r = saveEntryEverywhere(d, { ...main, name: 'Nacos 控制台', url: 'http://{ip}:18848/nacos', note: 'nacos/nacos', viaJump: true }, sibs.map((x) => x.id));
  assert.deepEqual(r.updated.sort(), ['开发', '测试'].sort());
  assert.deepEqual(r.skipped, []);
  for (const env of ['prod', 'test', 'dev']) {
    const c = d.consoles!.find((x) => x.envId === env)!;
    assert.equal(c.name, 'Nacos 控制台');
    assert.equal(c.url, 'http://{ip}:18848/nacos');
    assert.equal(c.note, 'nacos/nacos');
    assert.equal(c.viaJump, true);
  }
  assert.equal(d.consoles!.find((x) => x.envId === 'test')!.ipFrom, 's2b', 'per-env IP source kept');
  assert.equal(resolve(d, d.consoles!.find((x) => x.envId === 'test')!).url, 'http://10.0.1.2:18848/nacos');
  assert.equal(d.consoles!.find((x) => x.envId === 'x')!.url, 'http://{ip}:8848/nacos', 'other project untouched');
  // Only listed siblings change.
  const r2 = saveEntryEverywhere(d, { ...d.consoles!.find((x) => x.id === main.id)!, url: 'http://{ip}:9999' }, [sibs[0].id]);
  assert.equal(r2.updated.length, 1);
  // An id that isn't a sibling is ignored (no cross-project edits through this call).
  const foreign = d.consoles!.find((x) => x.envId === 'x')!;
  saveEntryEverywhere(d, { ...d.consoles!.find((x) => x.id === main.id)!, url: 'http://{ip}:1' }, [foreign.id]);
  assert.equal(d.consoles!.find((x) => x.id === foreign.id)!.url, 'http://{ip}:8848/nacos');
});

test('edit everywhere: rename that clashes in a sibling env is skipped and reported', () => {
  const d = data();
  const [main] = saveEntry(d, { id: '', envId: 'prod', name: 'Nacos', url: 'http://{ip}:8848/nacos' }, ['test']);
  saveEntry(d, { id: '', envId: 'test', name: 'Kibana', url: 'http://{ip}:5601' });
  const sibs = siblingEntries(d, main.id);
  const r = saveEntryEverywhere(d, { ...main, name: 'Kibana' }, sibs.map((x) => x.id));
  assert.deepEqual(r.skipped, ['测试']);
  assert.equal(d.consoles!.filter((x) => x.envId === 'test' && x.name === 'Nacos').length, 1, 'copy left as it was');
});
