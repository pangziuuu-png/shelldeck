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
    # Build: output panel + always-visible input row, as separate pieces.
    ("""    this.detail.append(
      h('div', { class: 'dhd' }, h('span', { class: 'd' }, '选择左侧 key 查看')),
      h('div', { class: 'dbody' }),
      h('div', { class: 'cons' }, this.out, h('div', { class: 'inrow' }, h('span', { class: 'g mono' }, `${conn.name}>`), this.input,
        h('button', { class: 'icon-btn', onclick: async () => { const c = await pickCommand(['redis']); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘ 命令库'))),
    );
    this.el = h('div', { class: 'pane redis-pane' });
    split(this.el, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, this.el.clientWidth - 360) });
    const cons = this.detail.querySelector('.cons') as HTMLElement;
    const top = h('div', { class: 'det-top' }, ...[...this.detail.children].filter((c) => c !== cons));
    split(this.detail, top, cons, { axis: 'y', key: 'redis.cons', sized: 'b', def: 230, min: 80, max: () => Math.max(120, this.detail.clientHeight - 120) });""",
     """    // Output starts collapsed: only the input line shows. Running a command opens it.
    this.toggleBtn = h('button', { class: 'icon-btn', title: '展开 / 收起命令输出', onclick: () => this.setOutput(!this.outOpen) }) as HTMLButtonElement;
    const outBox = h('div', { class: 'cons-out' },
      h('div', { class: 'cons-oh' }, h('span', { class: 'd' }, '命令输出'),
        h('button', { class: 'icon-btn', style: { marginLeft: 'auto' }, title: '清空输出', onclick: () => clear(this.out) }, '清空'),
        h('button', { class: 'icon-btn', title: '收起', onclick: () => this.setOutput(false) }, '▾ 收起')),
      this.out);
    const inrow = h('div', { class: 'inrow cons-in' }, h('span', { class: 'g mono' }, `${conn.name}>`), this.input,
      h('button', { class: 'icon-btn', onclick: async () => { const c = await pickCommand(['redis']); if (c) { this.input.value = c; this.input.focus(); } } }, '⌘ 命令库'),
      this.toggleBtn);
    const top = h('div', { class: 'det-top' }, h('div', { class: 'dhd' }, h('span', { class: 'd' }, '选择左侧 key 查看')), h('div', { class: 'dbody' }));
    this.mid = h('div', { class: 'det-mid' });
    this.consSplit = split(this.mid, top, outBox, { axis: 'y', key: 'redis.cons', sized: 'b', def: 200, min: 60, max: () => Math.max(100, this.mid.clientHeight - 120) });
    this.detail.append(this.mid, inrow);
    this.el = h('div', { class: 'pane redis-pane' });
    split(this.el, keys, this.detail, { axis: 'x', key: 'redis.keys', sized: 'a', def: 380, min: 200, max: () => Math.max(240, this.el.clientWidth - 360) });
    this.setOutput(localStorage.getItem('sd.redis.outOpen') === '1');"""),
    ("  private print(text: string, cls = '') {",
     """  private outOpen = false;
  private toggleBtn!: HTMLButtonElement;
  private mid!: HTMLElement;
  private consSplit!: HTMLElement;

  private setOutput(open: boolean) {
    this.outOpen = open;
    localStorage.setItem('sd.redis.outOpen', open ? '1' : '0');
    this.mid.classList.toggle('out-closed', !open);
    this.toggleBtn.textContent = open ? '▾ 收起输出' : '▴ 展开输出';
  }

  private print(text: string, cls = '') {"""),
    # Connection status goes to the key list footer, not the console.
    ("    this.print(`正在连接 ${this.conn.host}:${this.conn.port} …`, 'd');",
     "    clear(this.kmeta, `正在连接 ${this.conn.host}:${this.conn.port} …`);"),
    ("      this.print(`✓ 已连接 ${r.info}${r.hops.length ? ` · 经 ${r.hops.join(' → ')}` : ''}${this.conn.readOnly ? ' · 只读' : ''}`, 'g');",
     "      this.connInfo = `${r.info}${r.hops.length ? ` · 经 ${r.hops.join(' → ')}` : ''}${this.conn.readOnly ? ' · 只读' : ''}`;"),
    ("      this.print(`✗ ${e.message}`, 'r');",
     "      clear(this.kmeta, h('span', { class: 'r' }, `✗ ${e.message}`));"),
    ("    clear(this.kmeta, `匹配 ${this.pattern} · 已加载 ${this.keys.length} 个`);",
     "    clear(this.kmeta, `匹配 ${this.pattern} · 已加载 ${this.keys.length} 个`, this.connInfo ? h('span', { class: 'g', style: { marginLeft: 'auto' } }, `● ${this.connInfo}`) : null);"),
    ("  private outOpen = false;", "  private outOpen = false;\n  private connInfo = '';"),
    # Running a command opens the output.
    ("    this.print(`${this.conn.name}> ${line}`, 'g');",
     "    if (!this.outOpen) this.setOutput(true);\n    this.print(`${this.conn.name}> ${line}`, 'g');"),
])

css = r'''
/* redis console: collapsible output */
.redis-pane>.det{display:flex!important;flex-direction:column}
.det-mid{flex:1;min-height:0}
.det-mid.out-closed>.sd-split,.det-mid.out-closed>.cons-out{display:none!important}
.det-mid.out-closed>.det-top{flex:1 1 0}
.cons-out{display:flex;flex-direction:column;min-height:0;background:var(--bg-term);border-top:1px solid var(--line)}
.cons-oh{display:flex;align-items:center;gap:6px;padding:3px 10px;border-bottom:1px solid var(--line-2);font-size:12px;flex:none}
.cons-out .out{flex:1;min-height:0;overflow:auto;padding:8px 14px;font-size:12.5px;line-height:1.55;white-space:pre-wrap;word-break:break-all}
.cons-in{flex:0 0 34px;background:var(--bg-term);border-top:1px solid var(--line)}
.cons-in input{flex:1;background:transparent;border:none;color:var(--text);font-family:Consolas,"Microsoft YaHei",monospace;outline:none;font-size:13px;min-width:0}
.cons-in .icon-btn{white-space:nowrap}
.kmeta{display:flex;gap:8px;overflow:hidden;white-space:nowrap}
'''
p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
if '/* redis console: collapsible output */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
