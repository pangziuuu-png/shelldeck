import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../store';
import { Api } from '../api';
import { codeProblem, initials, normalizeCode, suggestCode } from '../projcode';
import { buildPack, matchProject, previewImport, applyPack } from '../pack';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sd-code-'));
const mkApi = (dir = tmp()) => { const s = new Store(dir); s.unlock('master-123'); return { s, api: new Api(s, () => undefined), dir }; };

test('code format and suggestions', () => {
  assert.equal(normalizeCode('  yf-zhyq-2026-018 '), 'YF-ZHYQ-2026-018');
  for (const ok of ['YF-ZHYQ-2026-018', 'LITEAISS', 'P2026.031', 'A_1', 'XL']) assert.equal(codeProblem(ok), null, ok);
  assert.match(codeProblem('')!, /请填写/);
  assert.match(codeProblem('A')!, /至少 2 位/);
  assert.match(codeProblem('YF ZHYQ')!, /空格/);
  assert.match(codeProblem('智慧园区')!, /中文/);
  assert.match(codeProblem('-ABC')!, /开头/);
  assert.match(codeProblem('A/B')!, /只能用/);
  assert.match(codeProblem('X'.repeat(41))!, /最多 40/);
  // Pinyin initials, heteronyms in place names, letters/digits kept, punctuation dropped.
  assert.equal(initials('某市智慧园区'), 'MSZHYQ');
  assert.equal(initials('重庆银行'), 'CQYH');
  assert.equal(initials('长沙地铁 3 号线'), 'CSDT3HX');
  assert.equal(initials('liteaiss'), 'LITEAISS');
  assert.equal(initials('测试环境（备份）'), 'CSHJBF');
  const now = new Date(2026, 10, 26);
  assert.equal(suggestCode('某市智慧园区', [], now), 'MSZHYQ-2611');
  assert.equal(suggestCode('某市智慧园区', ['MSZHYQ-2611'], now), 'MSZHYQ-2611-2');
  assert.equal(suggestCode('某市智慧园区', ['mszhyq-2611', 'MSZHYQ-2611-2'], now), 'MSZHYQ-2611-3');
  assert.equal(suggestCode('liteaiss', [], now, false), 'LITEAISS');
  assert.equal(suggestCode('！！', [], now, false), 'PP'); // nothing usable in the name
  for (const n of ['某市智慧园区', '!!', 'a', 'x'.repeat(100)]) assert.equal(codeProblem(suggestCode(n, [], now)), null, n);
});

test('create requires a valid unique code; confirmed code is fixed; name/note editable', () => {
  const { api, s } = mkApi();
  api.saveProject({ name: '某市智慧园区', code: 'yf-zhyq-2026-018', note: '甲方：城投' });
  const p = s.data.projects[0];
  assert.equal(p.code, 'YF-ZHYQ-2026-018');
  assert.equal(p.codeConfirmed, true);
  assert.equal(p.note, '甲方：城投');
  assert.equal(s.data.envs.filter((e) => e.projectId === p.id).length, 3);
  assert.throws(() => api.saveProject({ name: '二期', code: 'YF-ZHYQ-2026-018' }), /已有项目「某市智慧园区」/);
  assert.throws(() => api.saveProject({ name: '二期', code: '智慧' }), /中文/);
  assert.throws(() => api.saveProject({ name: '  ', code: 'ABC' }), /项目名称/);
  assert.equal(api.checkProjectCode('yf-zhyq-2026-018', p.id), null, 'own code is fine for itself');
  api.saveProject({ id: p.id, name: '智慧园区（一期）', note: '' });
  assert.equal(p.name, '智慧园区（一期）');
  assert.equal(p.note, undefined);
  assert.throws(() => api.saveProject({ id: p.id, name: p.name, code: 'OTHER' }), /不能改/);
  assert.equal(p.code, 'YF-ZHYQ-2026-018');
  // Same code sent back unchanged is fine.
  api.saveProject({ id: p.id, name: p.name, code: 'yf-zhyq-2026-018' });
});

test('upgrade: old projects get unique unconfirmed codes; batch confirm is all-or-nothing', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify({ version: 1, projects: [
    { id: 'a', name: 'liteaiss', owner: 'personal' }, { id: 'b', name: '测试环境', owner: 'personal' }, { id: 'c', name: '测试环境', owner: 'personal' },
  ], envs: [], connections: [], certs: [], commands: [], history: [], openTabs: [] }));
  const { api, s } = mkApi(dir);
  assert.deepEqual(s.data.projects.map((p) => [p.code, p.codeConfirmed]), [['LITEAISS', false], ['CSHJ', false], ['CSHJ-2', false]]);
  // Persisted right away, so a second start keeps the same suggestions.
  assert.deepEqual(new Store(dir).data.projects.map((p) => p.code), ['LITEAISS', 'CSHJ', 'CSHJ-2']);
  // Unconfirmed codes can still be edited one by one.
  api.saveProject({ id: 'a', name: 'liteaiss', code: 'LITE-01' });
  assert.equal(s.data.projects[0].code, 'LITE-01');
  // Duplicate inside the batch: nothing changes.
  assert.throws(() => api.confirmProjectCodes({ b: 'CS', c: 'cs' }), /重复：CS/);
  assert.ok(s.data.projects.every((p) => !p.codeConfirmed));
  assert.throws(() => api.confirmProjectCodes({ b: 'LITE-01' }), /重复/);
  api.confirmProjectCodes({ a: 'LITE-01', b: 'CS-1', c: 'CS-2' });
  assert.deepEqual(s.data.projects.map((p) => [p.code, p.codeConfirmed]), [['LITE-01', true], ['CS-1', true], ['CS-2', true]]);
  assert.throws(() => api.confirmProjectCodes({ a: 'LITE-02' }), /已经确认/);
});

test('pack import matches by code; same name + different code asks; old packs match by name', () => {
  const a = mkApi();
  a.api.saveProject({ name: '某市智慧园区', code: 'YF-ZHYQ-2026-018' });
  const pa = a.s.data.projects[0];
  const envs = a.s.data.envs.filter((e) => e.projectId === pa.id).map((e) => e.id);
  const sec = { get: (k: any, id: string) => a.s.getSecret(k, id) };
  const pack = buildPack(a.s.data, sec, { projectId: pa.id, envIds: envs, certs: false, secrets: false, commands: false, exportedBy: 'A' });
  assert.equal(pack.project.code, 'YF-ZHYQ-2026-018');

  // B: same code under another name -> merge into it.
  const b = mkApi();
  b.api.saveProject({ name: '智慧园区', code: 'YF-ZHYQ-2026-018' });
  assert.deepEqual(matchProject(b.s.data, pack), { localProjectId: b.s.data.projects[0].id, match: 'code' });
  // C: same name, different code -> conflict, nothing auto-merged.
  const c = mkApi();
  c.api.saveProject({ name: '某市智慧园区', code: 'SZYQ-2611' });
  const m = matchProject(c.s.data, pack);
  assert.equal(m.match, 'name-conflict');
  assert.equal(m.localProjectId, undefined);
  assert.equal(m.sameName!.code, 'SZYQ-2611');
  const pv = previewImport(c.s.data, { get: () => undefined }, pack);
  assert.equal(pv.projectCode, 'YF-ZHYQ-2026-018');
  assert.equal(pv.localProjectId, undefined);
  // Import as new: keeps the pack's code, name gets （导入）.
  const sink = { data: c.s.data, get: () => undefined, set: () => {}, save: () => c.s.save() };
  applyPack(sink, pack, { picked: [], overwrite: [], commands: false });
  const np = c.s.data.projects.find((p) => p.code === 'YF-ZHYQ-2026-018')!;
  assert.equal(np.name, '某市智慧园区（导入）');
  assert.equal(np.codeConfirmed, true);
  // Old pack (no code) still matches by name.
  const old = { ...pack, project: { name: '某市智慧园区' } };
  assert.equal(matchProject(c.s.data, old).match, 'name');
  // Import as new when the pack code is already taken here: suggested code, left unconfirmed.
  applyPack(sink, pack, { picked: [], overwrite: [], commands: false });
  const dup = c.s.data.projects.filter((p) => p.name.startsWith('某市智慧园区')).at(-1)!;
  assert.notEqual(dup.code, 'YF-ZHYQ-2026-018');
  assert.equal(dup.codeConfirmed, false);
  assert.equal(new Set(c.s.data.projects.map((p) => p.code)).size, c.s.data.projects.length, 'codes stay unique');
});
