/**
 * 命令库分类和分组 (user request 2026-12-09: "命令库应该分一下标签，现在太多了").
 * Pure: derives the tab and sub-group of a command from its category and title, no data changes.
 *
 * Sub-groups come from the title: "平台｜…" / "Compose：…" prefixes when the title has one,
 * otherwise a few keyword rules per category (Docker: 容器 / 镜像 / 清理 …). A command that matches
 * nothing goes to 「其他」.
 */
export interface CmdLike { title: string; category: string; body: string; favorite?: boolean; builtin?: boolean }

/** Tab order and labels. Unknown categories (user-made) are appended after these. */
export const CATEGORY_LABEL: Record<string, string> = {
  linux: 'Linux', docker: 'Docker', k8s: 'K8s', k3s: 'K3s', tcpdump: '抓包',
  es: 'ES', kafka: 'Kafka', redis: 'Redis', zk: 'ZK', sql: 'SQL',
};
export const CATEGORY_ORDER = Object.keys(CATEGORY_LABEL);

export function categoryLabel(c: string): string {
  return CATEGORY_LABEL[c] ?? c;
}

const PREFIX = /^\s*([^｜|：:]{1,12})\s*[｜|]\s*/;
const COLON_PREFIX = /^\s*(Compose)\s*[：:]\s*/i;

/** Keyword groups for categories whose titles have no prefix. First match wins. */
const RULES: Record<string, [string, RegExp][]> = {
  docker: [
    ['清理', /清理|删除|prune/i],
    ['镜像', /镜像|image|tar/i],
    ['日志', /日志|log/i],
    ['文件', /拷|copy|cp\b/i],
    ['网络', /网络|IP|端口|network/i],
    ['容器', /容器|进入|重启|停止|环境变量|挂载|占用|退出码/],
    ['容器', /版本|存储目录/],
  ],
  k8s: [
    ['日志', /日志|log/i],
    ['发布', /发布|回滚|副本|重启|镜像|Deployment/i],
    ['网络', /Service|Ingress|端口|503/i],
    ['配置', /ConfigMap|Secret|PVC|存储/i],
    ['资源', /CPU|内存|节点|命名空间|集群|上下文/],
    ['Pod', /Pod|事件|进入|拷/i],
  ],
  linux: [
    ['磁盘', /磁盘|目录大小/],
    ['进程', /CPU|内存|进程|负载|服务状态/],
    ['日志', /日志/],
    ['网络', /端口|连通/],
    ['进程', /容器|Java/],
  ],
  // k3s: commands without a "平台｜…" prefix are the k3s cluster basics — same group as "K3S｜…".
  k3s: [
    ['镜像', /镜像|crictl images|tar/i],
    ['K3S', /.*/],
  ],
  sql: [
    ['MySQL', /MySQL/i],
    ['PG', /PG|Postgre/i],
  ],
  tcpdump: [
    ['文件', /文件|存|读取/],
    ['应用', /HTTP|DNS|MySQL|Redis|ping|ICMP/i],
    ['连接', /SYN|RST|建连|拒绝|重置|统计/i],
    ['基础', /.*/],
  ],
};

/** The sub-group of a command inside its category, and its title without the prefix. */
export function groupOf(c: CmdLike): { group: string; shortTitle: string } {
  const p = PREFIX.exec(c.title) ?? COLON_PREFIX.exec(c.title);
  if (p) return { group: p[1].trim(), shortTitle: c.title.slice(p[0].length) };
  for (const [g, re] of RULES[c.category] ?? []) if (re.test(c.title)) return { group: g, shortTitle: c.title };
  return { group: '其他', shortTitle: c.title };
}

/** Groups of a list of commands in first-seen order, with counts; 其他 last. */
export function groupsIn(list: CmdLike[]): { name: string; n: number }[] {
  const m = new Map<string, number>();
  for (const c of list) { const g = groupOf(c).group; m.set(g, (m.get(g) ?? 0) + 1); }
  const out = [...m.entries()].map(([name, n]) => ({ name, n }));
  return [...out.filter((x) => x.name !== '其他'), ...out.filter((x) => x.name === '其他')];
}

/** Tabs to show for the given categories (in the fixed order, user categories after). */
export function tabsFor(categories: string[]): string[] {
  const known = CATEGORY_ORDER.filter((c) => categories.includes(c));
  return [...known, ...categories.filter((c) => !CATEGORY_ORDER.includes(c))];
}

/** Search across title, body and the group/category words, all terms must match. */
export function matches(c: CmdLike, q: string): boolean {
  const terms = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const hay = `${c.title} ${c.body} ${groupOf(c).group} ${categoryLabel(c.category)} ${c.category}`.toLowerCase();
  return terms.every((t) => hay.includes(t));
}
