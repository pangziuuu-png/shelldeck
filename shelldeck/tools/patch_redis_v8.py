"""Redis tab v8: aligned bands + full-width output/input at the bottom."""
import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


OLD = """    const keys = h('div', { class: 'keys' },
      h('div', { class: 'kq' }, pat, h('button', { class: 'btn', onclick: () => { this.pattern = pat.value || '*'; this.scan(true); } }, 'SCAN'),
        !conn.readOnly && h('button', { class: 'btn pri', title: '新建 Key', onclick: () => this.newKey() }, '＋ 新建')),
      this.kmeta, this.klist, this.more);
    // Output starts collapsed: only the input line shows. Running a command opens it.
    this.toggleBtn = h('button', { class: 'icon-btn', title: '展开 / 收起命令输出', onclick: () => this.setOutput(!this.outOpen) }) as HTMLButtonElement;
    const outBox = h('div', { class: 'cons-out' },
      h('div', { class: 'cons-oh' }, h('span', { class: 'd' }, '命令输出'),
        h('button', { class: 'icon-btn', style: { marginLeft: 'auto' }, title: '清空输出', onclick: () => clear(this.out) }, '清空'),
        h('button', { class: 'icon-btn', title: '收起', onclick: () => this.setOutput(false) }, '▾ 收起')),
      this.out);
    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono cons-prompt', title: conn.name }, '>'), this.input,
      h('button', { class: 'icon-btn', title: '命令库', onclick: async () => { const c = await pickCommand(['redis'], this.selected ? { key: this.selected } : {}); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘'),
      this.toggleBtn);
    const top = h('div', { class: 'det-top' }, h('div', { class: 'dhd' }, h('span', { class: 'd' }, '选择左侧 key 查看')), h('div', { class: 'dbody' }));
    this.mid = h('div', { class: 'det-mid' });
    this.consSplit = split(this.mid, top, outBox, { axis: 'y', key: 'redis.cons', sized: 'b', def: 200, min: 60, max: () => Math.max(100, this.mid.clientHeight - 120) });
    this.detail.append(this.mid, inrow);
    this.el = h('div', { class: 'pane redis-pane' });
    split(this.el, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, this.el.clientWidth - 360) });
    this.setOutput(localStorage.getItem('sd.redis.outOpen') === '1');"""

NEW = """    // Layout: two columns share the same bands (toolbar 44px, sub bar 28px), so
    // the left and right edges line up. Output and input span the full width below.
    const keys = h('div', { class: 'keys rp-col' },
      h('div', { class: 'rp-top' }, pat, h('button', { class: 'btn', onclick: () => { this.pattern = pat.value || '*'; this.scan(true); } }, 'SCAN'),
        !conn.readOnly && h('button', { class: 'btn pri', title: '新建 Key', onclick: () => this.newKey() }, '＋ 新建')),
      this.kmeta, this.klist, this.more);
    this.kmeta.classList.add('rp-sub');
    this.toggleBtn = h('button', { class: 'icon-btn', title: '展开 / 收起命令输出', onclick: () => this.setOutput(!this.outOpen) }) as HTMLButtonElement;
    const outBox = h('div', { class: 'cons-out' },
      h('div', { class: 'cons-oh' }, h('span', { class: 'd' }, '命令输出'), this.outCmd,
        h('button', { class: 'icon-btn', style: { marginLeft: 'auto' }, title: '清空输出', onclick: () => { clear(this.out); this.outCmd.textContent = ''; } }, '清空'),
        h('button', { class: 'icon-btn', title: '收起', onclick: () => this.setOutput(false) }, '▾ 收起')),
      this.out);
    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono cons-prompt', title: conn.name }, `${conn.name}>`), this.inputBox,
      h('button', { class: 'btn', title: '命令库（也可以在空输入框里按 /）', onclick: () => this.openPicker() }, '⌘ 命令库'),
      this.toggleBtn);
    this.toggleBtn.classList.add('btn');
    this.toggleBtn.classList.remove('icon-btn');
    const dhd = h('div', { class: 'dhd rp-top' }, h('span', { class: 'd' }, '选择左侧 key 查看'));
    const dsub = h('div', { class: 'dsub rp-sub' });
    this.detail.classList.add('rp-col');
    this.detail.append(dhd, dsub, h('div', { class: 'dbody' }));
    const cols = h('div', { class: 'rp-cols' });
    split(cols, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, cols.clientWidth - 360) });
    this.mid = h('div', { class: 'rp-mid' });
    this.consSplit = split(this.mid, cols, outBox, { axis: 'y', key: 'redis.cons2', sized: 'b', def: 210, min: 60, max: () => Math.max(100, this.mid.clientHeight - 160) });
    this.el = h('div', { class: 'pane redis-pane rp' }, this.mid, inrow);
    this.setOutput(localStorage.getItem('sd.redis.outOpen') === '1');"""

patch('src/renderer/tabs/redis.ts', [
    (OLD, NEW),
    ("  private out = h('div', { class: 'out mono' });",
     "  private out = h('div', { class: 'out mono' });\n  private outCmd = h('span', { class: 'mono g', style: { marginLeft: '8px' } });"),
    # detail sub bar: info line under the header (aligned with the key-list meta line)
    ("      clear(body, this.renderValue(v));",
     "      const dsub = this.detail.querySelector('.dsub') as HTMLElement;\n"
     "      clear(dsub, v.type === 'string' ? `值 · ${(v.value ?? '').length} 字符` : `共 ${v.size} 项${v.truncated ? `（显示前 ${Array.isArray(v.value) ? v.value.length : ''} 项）` : ''}`,\n"
     "        !ro && v.type !== 'string' ? h('span', { style: { marginLeft: 'auto' } }, '每行右边可以编辑、删除') : null);\n"
     "      clear(body, this.renderValue(v));"),
    ("        v.type !== 'string' && h('span', { class: 'd' }, `共 ${v.size} 项${v.truncated ? `（显示前 ${Array.isArray(v.value) ? v.value.length : ''} 项）` : ''}`),\n", ""),
    ("        v.type === 'list' ? h('button', { class: 'btn', onclick: () => this.addItem(v, true) }, '＋ 加到开头') : null,\n"
     "        h('span', { class: 'd', style: { fontSize: '12px' } }, '每行右边可以编辑、删除')));",
     "        v.type === 'list' ? h('button', { class: 'btn', onclick: () => this.addItem(v, true) }, '＋ 加到开头') : null));"),
])
print('ok')
