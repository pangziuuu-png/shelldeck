import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/tabs/redis.ts', [
    # Short prompt; full connection name in the tooltip.
    ("    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono' }, `${conn.name}>`), this.input,\n"
     "      h('button', { class: 'icon-btn', onclick: async () => { const c = await pickCommand(['redis']); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘ 命令库'),",
     "    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono cons-prompt', title: conn.name }, '>'), this.input,\n"
     "      h('button', { class: 'icon-btn', title: '命令库', onclick: async () => { const c = await pickCommand(['redis']); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘'),"),
    ("    this.toggleBtn.textContent = open ? '▾ 收起输出' : '▴ 展开输出';",
     "    this.toggleBtn.textContent = open ? '▾' : '▴ 输出';\n    this.toggleBtn.title = open ? '收起命令输出' : '展开命令输出';"),
    ("    this.input = h('input', { placeholder: '输入 Redis 命令，回车执行，↑↓ 历史', onkeydown: (e: KeyboardEvent) => this.onKey(e) }) as HTMLInputElement;",
     "    this.input = h('input', { placeholder: 'Redis 命令，回车执行，↑↓ 历史', onkeydown: (e: KeyboardEvent) => this.onKey(e) }) as HTMLInputElement;"),
])

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
add = '''
.cons-in{flex-wrap:nowrap;overflow:hidden;gap:6px!important;padding:0 8px!important}
.cons-prompt{flex:none;font-weight:600}
.cons-in .icon-btn{flex:none}
'''
if '.cons-prompt{' not in s:
    io.open(p, 'w', encoding='utf8').write(s + add)
print('ok')
