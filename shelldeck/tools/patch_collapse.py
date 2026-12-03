import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/settings.ts', [
    ("  prevTab: '上一个标签',\n} as const;", "  prevTab: '上一个标签',\n  toggleSide: '收起 / 展开项目栏',\n} as const;"),
    ("  prevTab: 'Ctrl+Shift+Tab',\n};", "  prevTab: 'Ctrl+Shift+Tab',\n  toggleSide: 'Ctrl+B',\n};"),
])

patch('src/renderer/main.ts', [
    ("let railActive = 'conns';",
     "let railActive = 'conns';\n"
     "// Collapsing hides the project sidebar so tabs get the full width; remembered across restarts.\n"
     "let sideCollapsed = localStorage.getItem('sd.sideCollapsed') === '1';\n"
     "let bodyEl: HTMLElement | undefined;\n"
     "let collapseBtn: HTMLElement | undefined;\n"
     "function applySide() {\n"
     "  bodyEl?.classList.toggle('side-collapsed', sideCollapsed);\n"
     "  if (collapseBtn) { collapseBtn.textContent = sideCollapsed ? '»' : '«'; collapseBtn.title = `${sideCollapsed ? '展开' : '收起'}项目栏（${settings().keys.toggleSide}）`; collapseBtn.classList.toggle('on', sideCollapsed); }\n"
     "  // Terminals and splitters inside the active pane re-measure via their ResizeObservers.\n"
     "  window.dispatchEvent(new Event('resize'));\n"
     "}\n"
     "function toggleSide(force?: boolean) {\n"
     "  sideCollapsed = force ?? !sideCollapsed;\n"
     "  localStorage.setItem('sd.sideCollapsed', sideCollapsed ? '1' : '0');\n"
     "  applySide();\n"
     "}"),
    ("    h('div', { style: { marginTop: 'auto' }, class: railActive === 'settings' ? 'on' : '', title: '设置', onclick: () => { railActive = 'settings'; drawRail(); openPanel('settings'); } }, '⚙'),",
     "    (collapseBtn = h('div', { class: 'rail-collapse', style: { marginTop: 'auto' }, onclick: () => toggleSide() }, '«')),\n"
     "    h('div', { class: railActive === 'settings' ? 'on' : '', title: '设置', onclick: () => { railActive = 'settings'; drawRail(); openPanel('settings'); } }, '⚙'),"),
    ("    h('div', { class: 'body' }, rail, sideEl, h('div', { class: 'main' }, tabsEl, panesEl)),",
     "    (bodyEl = h('div', { class: 'body' }, rail, sideEl, h('div', { class: 'main' }, tabsEl, panesEl))),"),
    ("  onChange(drawSide);\n  drawSide();",
     "  onChange(drawSide);\n  drawSide();\n  applySide();"),
    ("    if (matches(e, 'closeTab') && active) { e.preventDefault(); closeView(active); }",
     "    if (matches(e, 'toggleSide')) { e.preventDefault(); toggleSide(); }\n"
     "    else if (matches(e, 'closeTab') && active) { e.preventDefault(); closeView(active); }"),
])
print('ok')
