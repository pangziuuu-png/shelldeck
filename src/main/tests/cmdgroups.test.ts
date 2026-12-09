import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builtinCommands } from '../commands';
import { groupOf, groupsIn, tabsFor, matches, categoryLabel } from '../cmdgroups';

const B = builtinCommands();
const cat = (c: string) => B.filter((x) => x.category === c);

test('every built-in command lands in a group; k3s uses its title prefixes', () => {
  for (const c of B) assert.ok(groupOf(c).group, c.title);
  const g = groupsIn(cat('k3s')).map((x) => x.name);
  for (const want of ['平台', 'Java', 'K3S', 'ES', 'PG', 'Redis', 'Kafka', 'SeaweedFS', 'Ingress', '变更']) assert.ok(g.includes(want), `k3s group ${want}: ${g}`);
  // The prefix is cut from the title shown in the list.
  const java = cat('k3s').find((c) => c.title.startsWith('Java｜'))!;
  assert.equal(groupOf(java).group, 'Java');
  assert.ok(!groupOf(java).shortTitle.startsWith('Java'));
});

test('docker splits into 容器 / 镜像 / 日志 / Compose / 清理 … and nothing big is left in 其他', () => {
  const g = groupsIn(cat('docker'));
  const names = g.map((x) => x.name);
  for (const want of ['容器', '镜像', '日志', 'Compose', '清理']) assert.ok(names.includes(want), `${want} in ${names}`);
  const other = g.find((x) => x.name === '其他')?.n ?? 0;
  assert.ok(other <= 3, `docker 其他 = ${other}`);
  // Compose titles use "Compose：" — grouped and the prefix cut.
  const up = cat('docker').find((c) => /Compose：启动/.test(c.title))!;
  assert.deepEqual(groupOf(up), { group: 'Compose', shortTitle: '启动 / 更新（后台）' });
  // Cleanup must not hide under 镜像 even though it mentions 镜像.
  assert.equal(groupOf(cat('docker').find((c) => /清理/.test(c.title))!).group, '清理');
});

test('k8s / linux / tcpdump get groups too; 其他 is small', () => {
  for (const c of ['k8s', 'linux', 'tcpdump']) {
    const g = groupsIn(cat(c));
    assert.ok(g.length >= 3, `${c}: ${JSON.stringify(g)}`);
    assert.ok((g.find((x) => x.name === '其他')?.n ?? 0) <= 3, `${c} 其他: ${JSON.stringify(g)}`);
  }
});

test('no big category leaves commands in 其他 (k3s basics go to K3S, crictl images to 镜像)', () => {
  for (const c of ['linux', 'docker', 'k8s', 'k3s', 'tcpdump', 'sql']) {
    const other = cat(c).filter((x) => groupOf(x).group === '其他').map((x) => x.title);
    assert.deepEqual(other, [], `${c}: ${other.join(' | ')}`);
  }
  assert.equal(groupOf(cat('k3s').find((x) => x.title === '节点状态')!).group, 'K3S');
  assert.equal(groupOf(cat('k3s').find((x) => x.title.startsWith('离线导入镜像'))!).group, '镜像');
});

test('其他 is always the last group', () => {
  const g = groupsIn([{ title: 'zzz', category: 'docker', body: '' }, { title: '镜像列表', category: 'docker', body: '' }]);
  assert.deepEqual(g.map((x) => x.name), ['镜像', '其他']);
});

test('tabs follow the fixed order; user categories come after', () => {
  assert.deepEqual(tabsFor(['k3s', 'mine', 'linux', 'docker']), ['linux', 'docker', 'k3s', 'mine']);
  assert.equal(categoryLabel('tcpdump'), '抓包');
  assert.equal(categoryLabel('mine'), 'mine');
});

test('search: every word must match title, command, group or category', () => {
  const c = cat('k3s').find((x) => x.title.startsWith('Java｜服务日志'))!;
  assert.ok(matches(c, 'java 日志'));
  assert.ok(matches(c, 'kubectl logs'));
  assert.ok(matches(c, 'K3s Java'));
  assert.ok(!matches(c, 'java redis'));
  assert.ok(matches(c, '   '));
});
