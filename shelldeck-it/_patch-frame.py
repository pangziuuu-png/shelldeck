# Redesign stage 1: app frame (title bar, rail, status bar) in main.ts.
import os
os.chdir(r'D:\Project\ShellDeck\shelldeck')

def sub(p, pairs):
    s = open(p, encoding='utf8').read()
    for a, b in pairs:
        assert a in s, (p, a[:90])
        s = s.replace(a, b)
    open(p, 'w', encoding='utf8').write(s)

sub('src/renderer/main.ts', [
# ---- rail: line icons, badges, lock at the bottom-left as in the design
("""  const drawRail = () => clear(rail,
    // Exactly one of these is lit; clicking shows that panel (and the project tree for 'projects').
    railBtn('home', '🏠', '主页'),
    railBtn('projects', '▤', `项目（${settings().keys.toggleSide}）`),
    h('div', { class: 'rail-sep' }),
    railBtn('consoles', '🌐', '服务控制台（全部项目）'), railBtn('certs', '🔑', '证书中心（全部项目）'),
    railBtn('cmds', '⌘', '命令库'), railBtn('forwards', '⇄', '端口转发'), railBtn('lan', '⇵', '局域网传输'), railBtn('hist', '⏱', '历史记录'), railBtn('tools', '🧰', '工具箱'),
    h('div', { style: { marginTop: 'auto' } }),
    railBtn('team', '⚑', '团队'),
    railBtn('settings', '⚙', '设置'),
    h('div', { style: { marginBottom: '10px' }, title: '锁定', onclick: lock }, '🔒'));
  // Clicking a rail button opens its panel (activate() lights the button to match the active tab).
  // Clicking the lit 项目 button collapses the tree, so the tabs can use the full width.
  const railBtn = (id: string, icon: string, title: string) =>
    h('div', { class: railActive === id ? 'on' : '', title, onclick: () => (id === 'projects' && railActive === 'projects' ? toggleSide() : openPanel(id)) }, icon);""",
"""  const drawRail = () => clear(rail,
    // Exactly one of these is lit; clicking shows that panel (and the project tree for 'projects').
    railBtn('home', 'home', '主页'),
    railBtn('projects', 'tree', `项目（${settings().keys.toggleSide}）`),
    h('div', { class: 'sep', role: 'separator' }),
    railBtn('consoles', 'console', '服务控制台（全部项目）'),
    railBtn('certs', 'cert', '证书中心（全部项目）', railBadges.certs),
    railBtn('cmds', 'cmdlist', '命令库'),
    railBtn('forwards', 'tunnel', '端口转发', railBadges.forwards, true),
    railBtn('lan', 'lan', '局域网传输'), railBtn('hist', 'history', '历史记录'), railBtn('tools', 'toolbox', '工具箱'),
    h('div', { class: 'grow', 'aria-hidden': 'true' }),
    railBtn('team', 'team', '团队'),
    railBtn('settings', 'gear', '设置'),
    h('button', { type: 'button', class: 'rb lockb', title: '锁定（保险库已解锁）', 'aria-label': '锁定', onclick: lock }, icon('unlock')));
  // Clicking a rail button opens its panel (activate() lights the button to match the active tab).
  // Clicking the lit 项目 button collapses the tree, so the tabs can use the full width.
  // A badge shows a count that needs attention (yellow) or something running (green).
  const railBtn = (id: string, ic: IconName, title: string, badge = 0, green = false) =>
    h('button', { type: 'button', class: `rb ${railActive === id ? 'on' : ''}`, title, 'aria-label': title, 'aria-current': railActive === id ? 'page' : undefined,
      onclick: () => (id === 'projects' && railActive === 'projects' ? toggleSide() : openPanel(id)) },
      icon(ic), badge > 0 && h('span', { class: `bdg ${green ? 'g' : ''}` }, String(badge)));"""),
# ---- title bar: logo, version, global search, tools (update pill goes here, theme toggle)
("""    (titleEl = h('div', { class: 'title' }, h('div', { class: 'logo' }, logoMark(), h('span', null, 'Shell', h('b', null, 'Deck'))), h('span', { class: 'd', style: { fontSize: '12px' } }, 'v0.33.0 · 运维交付工具'))),""",
"""    (titleEl = h('div', { class: 'title' },
      h('div', { class: 'logo' }, logoMark(), h('span', null, 'Shell', h('b', null, 'Deck'))),
      h('span', { class: 'ver' }, 'v0.33.0 · 运维交付工具'),
      h('button', { type: 'button', class: 'gsearch', 'aria-label': '搜索项目和连接', onclick: () => focusSearch() },
        icon('search'), h('span', { class: 'lbl' }, '搜索项目 / 编号 / 名称 / IP'), (searchKbd = h('span', { class: 'kbd' }, settings().keys.findConn))),
      (titleTools = h('div', { class: 'tools' }, themeBtn())))),"""),
("  if (window.sd.update) initUpdateUi(titleEl).catch(() => undefined);",
 "  if (window.sd.update) initUpdateUi(titleTools).catch(() => undefined);\n  onSettings(() => { searchKbd.textContent = settings().keys.findConn; });\n  refreshRailBadges();\n  setInterval(refreshRailBadges, 30000);"),
("let titleEl: HTMLElement;",
 """let titleEl: HTMLElement;
let titleTools: HTMLElement;
let searchKbd: HTMLElement;
/** Rail badges: certificates that expired or expire within 30 days, port forwards running now. */
const railBadges = { certs: 0, forwards: 0 };
let fwRunning = 0;
async function refreshRailBadges() {
  const soon = Date.now() + 30 * 86400000;
  const certs = S.data.certs.filter((c) => c.notAfter && new Date(c.notAfter).getTime() < soon).length;
  let fw = fwRunning;
  try { fw = (await call<{ status: { running: boolean }[] }>('fwList')).status.filter((x) => x.running).length; } catch { /* locked */ }
  if (certs === railBadges.certs && fw === railBadges.forwards) return;
  railBadges.certs = certs; railBadges.forwards = fw; fwRunning = fw;
  drawRailFn?.();
  drawStatus();
}
/** Title-bar theme toggle: flips between dark and light (the 设置 page still offers 跟随系统). */
function themeBtn(): HTMLElement {
  const b = h('button', { type: 'button', class: 'ibtn' }) as HTMLButtonElement;
  const paint = () => {
    const dark = effectiveTheme() === 'dark';
    b.title = dark ? '切换到亮色主题' : '切换到暗色主题';
    b.setAttribute('aria-label', b.title);
    clear(b, icon(dark ? 'sun' : 'moon'));
  };
  b.onclick = () => { update({ theme: effectiveTheme() === 'dark' ? 'light' : 'dark' }); paint(); };
  onSettings(paint);
  paint();
  return b;
}
/** Global search lives in the project tree: bring that up and focus it. */
function focusSearch() {
  if (railActive !== 'projects') openPanel('projects');
  if (sideCollapsed) toggleSide(false);
  searchIn.focus();
  searchIn.select();
}"""),
# keyboard: findConn uses the same helper
("""    else if (matches(e, 'findConn')) {
      e.preventDefault();
      // Search lives in the project tree, so bring that up first no matter which panel is showing.
      if (railActive !== 'projects') openPanel('projects');
      if (sideCollapsed) toggleSide(false);
      searchIn.focus();
      searchIn.select();
    }""",
"""    else if (matches(e, 'findConn')) {
      e.preventDefault();
      // Search lives in the project tree, so bring that up first no matter which panel is showing.
      focusSearch();
    }"""),
# ---- status bar
("""  clear(statusEl,
    h('span', { class: 'g' }, '● 已解锁'),
    h('span', null, `${d.connections.length} 个连接`),
    h('span', null, `${views.filter((v) => v.connId).length} 个打开的会话`),
    h('span', { style: { marginLeft: 'auto' } }, '密码与证书已加密保存 · Ctrl+W 关闭标签'));""",
"""  const st = (ic: IconName, ...kids: (Node | string | false)[]) => h('span', { class: 'sg' }, icon(ic), ...kids);
  clear(statusEl,
    st('unlock', h('span', { class: 'ok' }, '已解锁')),
    st('link', h('span', { class: 'v' }, String(d.connections.length)), ' 个连接'),
    st('terminal', h('span', { class: 'v' }, String(views.filter((v) => v.connId).length)), ' 个打开的会话'),
    fwRunning > 0 && st('tunnel', h('span', { class: 'v' }, String(fwRunning)), ' 条转发运行中'),
    h('span', { class: 'sr' },
      st('shield', '密码与证书已加密保存'),
      h('span', { class: 'sg' }, h('span', { class: 'kbd' }, settings().keys.closeTab), ' 关闭标签')));"""),
])
print('ok')
