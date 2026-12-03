# Redesign stage 1: home page, matching the Open Design project's 主页.
import os, re
os.chdir(r'D:\Project\ShellDeck\shelldeck')
p = 'src/renderer/main.ts'
s = open(p, encoding='utf8').read()
start = s.index('function home(): HTMLElement {')
end = s.index('/** Quick "new connection": pick the first env')
new_home = r'''function home(): HTMLElement {
  const el = h('div', { class: 'home' });
  /** Blocked dangerous operations from history (newest first), loaded with each draw. */
  let blocked: { connId: string; text: string; at: number }[] = [];
  const draw = () => {
    const d = S.data;
    const recent = [...d.connections].filter((c) => c.lastUsedAt).sort((a, b) => b.lastUsedAt! - a.lastUsedAt!).slice(0, 6);
    const activeCount = views.filter((v) => v.connId && !v.split).length;
    const soon = Date.now() + 30 * 86400000;
    const certsSoon = d.certs.filter((c) => c.notAfter && new Date(c.notAfter).getTime() < soon)
      .sort((a, b) => new Date(a.notAfter!).getTime() - new Date(b.notAfter!).getTime());
    const prodRo = d.connections.filter((c) => c.readOnly && S.envOf(c)?.kind === 'prod');
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const blockedToday = blocked.filter((b) => b.at >= today.getTime());

    const stat = (n: number, label: string, tone?: string) =>
      h('div', { class: 'stat' }, h('div', { class: `n ${n ? tone ?? '' : ''}` }, String(n)), h('div', { class: 'l' }, label));
    const where = (c: Conn) => {
      const env = S.envOf(c);
      const proj = env && d.projects.find((x) => x.id === env.projectId);
      return [proj?.name, env?.name, c.readOnly ? '只读' : '', `${c.username ? c.username + '@' : ''}${c.host}:${c.port}`].filter(Boolean).join(' · ');
    };
    const recentRow = (c: Conn) => h('button', { type: 'button', class: 'rc', onclick: () => openConn(c.id), title: '点击打开' },
      typeTag(c.type),
      h('span', { class: 'body2' }, h('span', { class: 'nm' }, c.name), h('span', { class: 'meta' }, where(c))),
      h('span', { class: 'when' }, c.lastUsedAt ? ago(c.lastUsedAt) : ''),
      h('span', { class: 'go' }, icon('chev')));

    type Al = { tone: '' | 'dan'; ic: IconName; t1: string; t2: string; mono?: boolean; act: string; fn: () => void };
    const days = (iso: string) => Math.ceil((new Date(iso).getTime() - Date.now()) / 86400000);
    const alerts: Al[] = [
      ...certsSoon.map((c): Al => {
        const n = days(c.notAfter!);
        const env = c.envId ? d.envs.find((e) => e.id === c.envId) : undefined;
        const proj = env && d.projects.find((x) => x.id === env.projectId);
        return { tone: n < 0 ? 'dan' : '', ic: 'cert', t1: n < 0 ? `证书 ${c.name} 已过期 ${-n} 天` : `证书 ${c.name} 将在 ${n} 天后到期`,
          t2: `${c.notAfter!.slice(0, 10)} 到期${proj ? ` · ${proj.name}` : ''}`, act: '更新', fn: () => openPanel('certs') };
      }),
      ...blocked.slice(0, 3).map((b): Al => {
        const c = S.conn(b.connId);
        return { tone: 'dan', ic: 'ban', t1: `在 ${c?.name ?? '已删除的连接'} 拦截了一条写操作`, t2: b.text, mono: true, act: '查看', fn: () => openPanel('hist') };
      }),
      ...prodRo.map((c): Al => ({ tone: '', ic: 'shield', t1: `${c.name} 是生产 · 只读保护已开`, t2: '写操作会被拦截，危险命令需输入连接名确认', act: '打开', fn: () => openConn(c.id) })),
    ];

    clear(el, h('div', { class: 'home-in' },
      h('div', null,
        h('h1', { class: 'hi' }, `${greeting()}，`, h('b', null, '这里是 ShellDeck')),
        h('div', { class: 'hsub' }, `${d.connections.length} 个连接 · ${activeCount} 个正在使用` + (recent[0] ? ` · 上次打开 ${recent[0].name}` : ''))),
      h('div', { class: 'quick' },
        h('button', { type: 'button', class: 'btn pri', onclick: quickNewConn }, icon('plus'), '新建连接'),
        h('button', { type: 'button', class: 'btn', onclick: () => importXshell() }, icon('import'), '导入（Xshell / .ssh）'),
        h('button', { type: 'button', class: 'btn', onclick: () => openPanel('cmds') }, icon('cmdlist'), '命令库'),
        h('button', { type: 'button', class: 'btn', onclick: () => openPanel('certs') }, icon('cert'), '证书管理')),
      h('div', { class: 'stat4' },
        stat(d.connections.length, '连接总数'),
        stat(activeCount, '活动会话'),
        stat(certsSoon.length, '证书 30 天内到期', 'y'),
        stat(blockedToday.length, '今天拦截的危险操作', 'r')),
      !d.connections.length
        ? h('div', { class: 'card' }, h('div', { class: 'card-h' }, h('b', null, '开始使用')),
            h('div', { class: 'empty-c' },
              h('div', null, '1. 在左侧新建项目（自动生成生产 / 测试 / 开发三个环境）'),
              h('div', null, '2. 鼠标移到环境上，点「＋」新建连接'),
              h('div', null, '3. 需要证书或私钥的，先到「证书中心」导入'),
              h('div', { style: { display: 'flex', gap: '8px', marginTop: '10px' } },
                h('button', { type: 'button', class: 'btn pri', onclick: newProject }, icon('plus'), '新建项目'),
                h('button', { type: 'button', class: 'btn', onclick: () => importXshell() }, icon('import'), '从 Xshell 导入'))))
        : h('div', { class: 'home-cols' },
            h('div', { class: 'card' },
              h('div', { class: 'card-h' }, h('b', null, '最近使用'), h('span', { class: 'r' }, h('button', { type: 'button', class: 'btn', onclick: () => openPanel('projects') }, '全部连接'))),
              recent.length ? recent.map(recentRow) : h('div', { class: 'empty-c' }, '还没有使用记录，双击左侧连接开始。')),
            h('div', { class: 'card' },
              h('div', { class: 'card-h' }, h('b', null, '需要留意')),
              alerts.length
                ? alerts.map((a) => h('div', { class: `alert ${a.tone}` },
                    h('span', { class: 'ai' }, icon(a.ic)),
                    h('span', { class: 'txt' }, h('span', { class: 't1' }, a.t1), h('span', { class: `t2 ${a.mono ? 'mono' : ''}`, title: a.t2 }, a.t2)),
                    h('button', { type: 'button', class: 'btn', onclick: a.fn }, a.act)))
                : h('div', { class: 'empty-c' }, '一切正常，没有需要处理的提醒。')))));
  };
  const loadBlocked = async () => {
    try {
      const all = await call<{ connId: string; text: string; at: number; blocked?: boolean }[]>('history');
      blocked = all.filter((x) => x.blocked).sort((a, b) => b.at - a.at);
    } catch { blocked = []; }
    draw();
  };
  onChange(() => { draw(); void loadBlocked(); });
  draw();
  void loadBlocked();
  return el;
}

/** "5 分钟前" style relative time for the home page. */
function ago(t: number): string {
  const m = Math.round((Date.now() - t) / 60000);
  return m < 1 ? '刚刚' : m < 60 ? `${m} 分钟前` : m < 1440 ? `${Math.round(m / 60)} 小时前` : `${Math.round(m / 1440)} 天前`;
}

'''
s = s[:start] + new_home + s[end:]
# imports: icons + settings helpers
s = s.replace("import { popOut, isPopped, focusPop, dropPop, dockPop, closeAllPops, onPopReturn, setPopCloseKey } from './popout';",
              "import { popOut, isPopped, focusPop, dropPop, dockPop, closeAllPops, onPopReturn, setPopCloseKey } from './popout';\nimport { icon, type IconName } from './icons';", 1)
open(p, 'w', encoding='utf8').write(s)
print('ok')
