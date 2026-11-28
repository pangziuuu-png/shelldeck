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
    ("import { pickCommand } from '../commandPicker';",
     "import { pickCommand } from '../commandPicker';\nimport { newRedisKey } from '../redisNewKey';\nimport { contextMenu, modal } from '../util';"),
    # New Key button next to SCAN
    ("      h('div', { class: 'kq' }, pat, h('button', { class: 'btn', onclick: () => { this.pattern = pat.value || '*'; this.scan(true); } }, 'SCAN')),",
     "      h('div', { class: 'kq' }, pat, h('button', { class: 'btn', onclick: () => { this.pattern = pat.value || '*'; this.scan(true); } }, 'SCAN'),\n"
     "        !conn.readOnly && h('button', { class: 'btn pri', title: '新建 Key', onclick: () => this.newKey() }, '＋ 新建')),"),
    # Right-click on a key in the list
    ("      h('div', { class: `k ${k.key === this.selected ? 'sel' : ''}`, onclick: () => this.open(k.key), title: k.key },",
     "      h('div', { class: `k ${k.key === this.selected ? 'sel' : ''}`, onclick: () => this.open(k.key), title: k.key, oncontextmenu: (e: MouseEvent) => this.keyMenu(e, k.key) },"),
    # Header: rename + TTL dialog + structured delete
    ("          !ro && h('button', { class: 'btn', onclick: () => this.prefill(`EXPIRE ${quote(key)} `) }, '设置 TTL'),",
     "          !ro && h('button', { class: 'btn', onclick: () => this.setTtl(key, v.ttl) }, '设置 TTL'),\n"
     "          !ro && h('button', { class: 'btn', onclick: () => this.renameKey(key) }, '重命名'),"),
    ("      clear(body, this.renderValue(v));",
     "      clear(body, this.renderValue(v));\n"
     "      if (!ro && v.type !== 'string' && v.type !== 'none') body.appendChild(h('div', { class: 'rk-addrow' }, h('button', { class: 'btn', onclick: () => this.addItem(v) }, `＋ 添加${v.type === 'hash' ? '字段' : v.type === 'zset' ? '成员' : v.type === 'stream' ? '消息' : '一项'}`),\n"
     "        v.type === 'list' ? h('button', { class: 'btn', onclick: () => this.addItem(v, true) }, '＋ 加到开头') : null,\n"
     "        h('span', { class: 'd', style: { fontSize: '12px' } }, '每行右边可以编辑、删除')));"),
    # Row actions in tables + string editing
    ("    const tbl = (cols: string[], rows: string[][]) =>\n"
     "      h('table', null, h('tr', null, h('th', { style: { width: '50px' } }, '#'), cols.map((c) => h('th', null, c))),\n"
     "        rows.map((r, i) => h('tr', null, h('td', { class: 'd' }, i + 1), r.map((c) => h('td', { class: 'mono', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, pretty(c))))));\n"
     "    switch (v.type) {\n"
     "      case 'string': return h('pre', { class: 'mono' }, pretty(v.value ?? ''));",
     "    const ro = this.conn.readOnly;\n"
     "    const acts = (i: number, r: string[]) => ro ? null : h('td', { class: 'rk-acts' },\n"
     "      v.type !== 'stream' ? h('span', { class: 'kf-mini', title: '编辑', onclick: () => this.editItem(v, i, r) }, '✎') : null,\n"
     "      h('span', { class: 'kf-mini r', title: '删除', onclick: () => this.delItem(v, i, r) }, '✕'));\n"
     "    const tbl = (cols: string[], rows: string[][]) =>\n"
     "      h('table', null, h('tr', null, h('th', { style: { width: '50px' } }, '#'), cols.map((c) => h('th', null, c)), ro ? null : h('th', { style: { width: '60px' } })),\n"
     "        rows.map((r, i) => h('tr', null, h('td', { class: 'd' }, i + 1), r.map((c) => h('td', { class: 'mono', style: { whiteSpace: 'pre-wrap', wordBreak: 'break-all' } }, pretty(c))), acts(i, r))));\n"
     "    switch (v.type) {\n"
     "      case 'string': return ro ? h('pre', { class: 'mono' }, pretty(v.value ?? '')) : this.stringEditor(v);"),
    ("  private prefill(text: string) {",
     "  // ---------- structured writes ----------\n"
     "  private async newKey() {\n"
     "    if (!this.sid) return;\n"
     "    const prefix = this.pattern && this.pattern !== '*' ? this.pattern.replace(/\\*+$/, '') : '';\n"
     "    const k = await newRedisKey(this.conn, this.sid, prefix);\n"
     "    if (k) { await this.scan(true); this.open(k); }\n"
     "  }\n\n"
     "  private keyMenu(e: MouseEvent, key: string) {\n"
     "    e.preventDefault();\n"
     "    const ro = this.conn.readOnly;\n"
     "    contextMenu(e.clientX, e.clientY, [\n"
     "      { label: '查看', act: () => this.open(key) },\n"
     "      { label: '复制 key', act: () => navigator.clipboard.writeText(key) },\n"
     "      '-',\n"
     "      { label: '＋ 新建 Key…', disabled: ro, act: () => this.newKey() },\n"
     "      { label: '＋ 用这个前缀新建…', disabled: ro, act: async () => { const p = key.includes(':') ? key.slice(0, key.lastIndexOf(':') + 1) : ''; const k = await newRedisKey(this.conn, this.sid!, p); if (k) { await this.scan(true); this.open(k); } } },\n"
     "      { label: '重命名…', disabled: ro, act: () => this.renameKey(key) },\n"
     "      { label: '设置 TTL…', disabled: ro, act: () => this.setTtl(key) },\n"
     "      '-',\n"
     "      { label: '删除', danger: true, disabled: ro, act: () => this.runLine(`DEL ${quote(key)}`) },\n"
     "    ]);\n"
     "  }\n\n"
     "  private async edit(key: string, op: string, a: string, b?: string, c?: string) {\n"
     "    try {\n"
     "      const r = await guarded(this.conn.name, `${op} ${key} ${a}`, (confirm) => call('redisEdit', this.sid, key, op, a, b, c, confirm));\n"
     "      if (r === undefined) return false;\n"
     "      return true;\n"
     "    } catch (e: any) {\n"
     "      toast(e.message, 'err');\n"
     "      return false;\n"
     "    }\n"
     "  }\n\n"
     "  private stringEditor(v: KeyValue) {\n"
     "    const ta = h('textarea', { class: 'in mono rk-str', spellcheck: 'false' }) as HTMLTextAreaElement;\n"
     "    ta.value = v.value ?? '';\n"
     "    const save = h('button', { class: 'btn pri', disabled: true, onclick: async () => { if (await this.edit(v.key, 'set', ta.value)) { toast('已保存（TTL 不变）', 'ok'); this.open(v.key); } } }, '保存') as HTMLButtonElement;\n"
     "    const fmt = h('button', { class: 'btn', onclick: () => { ta.value = pretty(ta.value); ta.dispatchEvent(new Event('input')); } }, '格式化 JSON');\n"
     "    ta.oninput = () => (save.disabled = ta.value === (v.value ?? ''));\n"
     "    return h('div', { class: 'rk-strbox' }, ta, h('div', { class: 'rk-addrow' }, save, fmt, h('span', { class: 'd', style: { fontSize: '12px' } }, `${(v.value ?? '').length} 字符`)));\n"
     "  }\n\n"
     "  private async editItem(v: KeyValue, i: number, r: string[]) {\n"
     "    const two = v.type === 'hash' || v.type === 'zset';\n"
     "    const a = h('input', { class: 'in mono', value: r[0] }) as HTMLInputElement;\n"
     "    const b = h(v.type === 'hash' ? 'textarea' : 'input', { class: 'in mono', rows: '6', value: r[1] ?? '' }) as HTMLInputElement;\n"
     "    if (v.type === 'hash') (b as any).value = pretty(r[1] ?? '');\n"
     "    const labels: Record<string, [string, string?]> = { hash: ['字段', '值'], zset: ['成员', '分数'], list: ['值'], set: ['成员'] };\n"
     "    const [l1, l2] = labels[v.type] ?? ['值'];\n"
     "    const ok = await modal(`编辑 · ${v.key}`, h('div', null, h('div', { class: 'row' }, h('label', null, l1), a), two ? h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', null, l2!), b) : null,\n"
     "      v.type === 'list' ? h('div', { class: 'd', style: { fontSize: '12px' } }, `第 ${i + 1} 项（下标 ${i}）`) : null), [{ label: '取消' }, { label: '保存', kind: 'pri', value: true }], 600);\n"
     "    if (!ok) return;\n"
     "    let done = false;\n"
     "    if (v.type === 'hash') done = a.value === r[0] ? await this.edit(v.key, 'hset', r[0], (b as any).value) : await this.edit(v.key, 'hrename', r[0], (b as any).value, a.value);\n"
     "    else if (v.type === 'list') done = await this.edit(v.key, 'lset', String(i), a.value);\n"
     "    else if (v.type === 'set') done = a.value === r[0] || await this.edit(v.key, 'sreplace', r[0], a.value);\n"
     "    else if (v.type === 'zset') done = a.value === r[0] ? await this.edit(v.key, 'zadd', r[0], b.value) : await this.edit(v.key, 'zreplace', r[0], a.value, b.value);\n"
     "    if (done) this.open(v.key);\n"
     "  }\n\n"
     "  private async delItem(v: KeyValue, i: number, r: string[]) {\n"
     "    const what = v.type === 'list' ? `第 ${i + 1} 项` : r[0];\n"
     "    const ok = await modal('删除', h('div', null, `从 ${v.key} 删除 ${what}？`, v.size <= 1 ? h('div', { class: 'y', style: { marginTop: '6px', fontSize: '12px' } }, '这是最后一项，删除后整个 key 会消失') : null), [{ label: '取消' }, { label: '删除', kind: 'dan', value: true }], 420);\n"
     "    if (!ok) return;\n"
     "    const op = { hash: 'hdel', list: 'lremAt', set: 'srem', zset: 'zrem', stream: 'xdel' }[v.type as 'hash'];\n"
     "    if (await this.edit(v.key, op, v.type === 'list' ? String(i) : r[0])) { if (v.size <= 1) { this.scan(true); } else this.open(v.key); }\n"
     "  }\n\n"
     "  private async addItem(v: KeyValue, head = false) {\n"
     "    const a = h('input', { class: 'in mono' }) as HTMLInputElement;\n"
     "    const b = h(v.type === 'hash' ? 'textarea' : 'input', { class: 'in mono', rows: '4', type: v.type === 'zset' ? 'number' : 'text' }) as HTMLInputElement;\n"
     "    const two = v.type === 'hash' || v.type === 'zset';\n"
     "    const isStream = v.type === 'stream';\n"
     "    const json = h('textarea', { class: 'in mono', rows: '6', placeholder: '{\"event\":\"online\",\"ip\":\"10.20.5.17\"}' }) as HTMLTextAreaElement;\n"
     "    const body = isStream ? h('div', null, h('div', { class: 'd', style: { fontSize: '12px', marginBottom: '6px' } }, '消息字段，JSON 对象；ID 自动生成'), json)\n"
     "      : h('div', null, h('div', { class: 'row' }, h('label', null, v.type === 'hash' ? '字段' : v.type === 'zset' ? '成员' : '值'), a), two ? h('div', { class: 'row', style: { alignItems: 'start' } }, h('label', null, v.type === 'hash' ? '值' : '分数'), b) : null,\n"
     "        v.type === 'hash' ? h('div', { class: 'd', style: { fontSize: '12px' } }, '字段已存在时会覆盖它的值') : null);\n"
     "    const ok = await modal(`添加 · ${v.key}`, body, [{ label: '取消' }, { label: '添加', kind: 'pri', value: true }], 560);\n"
     "    if (!ok) return;\n"
     "    let done = false;\n"
     "    if (isStream) {\n"
     "      let o: Record<string, unknown>;\n"
     "      try { o = JSON.parse(json.value); } catch { return toast('不是合法的 JSON', 'err'); }\n"
     "      done = await this.edit(v.key, 'xadd', JSON.stringify(Object.entries(o).flatMap(([k, x]) => [k, typeof x === 'string' ? x : JSON.stringify(x)])));\n"
     "    } else if (v.type === 'hash') done = await this.edit(v.key, 'hset', a.value, (b as any).value);\n"
     "    else if (v.type === 'list') done = await this.edit(v.key, head ? 'lpush' : 'rpush', a.value);\n"
     "    else if (v.type === 'set') done = await this.edit(v.key, 'sadd', a.value);\n"
     "    else if (v.type === 'zset') done = await this.edit(v.key, 'zadd', a.value, b.value || '0');\n"
     "    if (done) this.open(v.key);\n"
     "  }\n\n"
     "  private async setTtl(key: string, cur?: number) {\n"
     "    const inp = h('input', { class: 'in mono', type: 'number', min: '0', value: cur && cur > 0 ? String(cur) : '' , placeholder: '秒，留空或 0 表示不过期' }) as HTMLInputElement;\n"
     "    const ok = await modal(`设置 TTL · ${key}`, h('div', null, h('div', { class: 'row' }, h('label', null, 'TTL（秒）'), inp),\n"
     "      h('div', { class: 'rk-seg' }, ...[[3600, '1 小时'], [86400, '1 天'], [604800, '7 天'], [0, '不过期']].map(([s, l]) => h('span', { onclick: () => (inp.value = s ? String(s) : '') }, String(l))))), [{ label: '取消' }, { label: '保存', kind: 'pri', value: true }], 440);\n"
     "    if (!ok) return;\n"
     "    if (await this.edit(key, 'expire', inp.value || '0')) { toast(Number(inp.value) > 0 ? `${inp.value} 秒后过期` : '已设为不过期', 'ok'); this.open(key); }\n"
     "  }\n\n"
     "  private async renameKey(key: string) {\n"
     "    const inp = h('input', { class: 'in mono', value: key }) as HTMLInputElement;\n"
     "    const ok = await modal('重命名 key', h('div', null, h('div', { class: 'row' }, h('label', null, '新名称'), inp), h('div', { class: 'd', style: { fontSize: '12px' } }, '新名称已存在时不会覆盖')), [{ label: '取消' }, { label: '重命名', kind: 'pri', value: true }], 520);\n"
     "    if (!ok || !inp.value.trim() || inp.value === key) return;\n"
     "    if (await this.edit(key, 'rename', inp.value.trim())) { toast('已重命名', 'ok'); await this.scan(true); this.open(inp.value.trim()); }\n"
     "  }\n\n"
     "  private prefill(text: string) {"),
])

css = r'''
/* redis structured edit */
.kq .btn.pri{white-space:nowrap}
.rk .row{grid-template-columns:70px 1fr}
.rk-seg{display:flex;gap:4px;flex-wrap:wrap}
.rk-seg span{padding:3px 11px;border-radius:5px;border:1px solid var(--line-3);color:var(--text-2);font-size:12px;cursor:pointer;user-select:none}
.rk-seg span.on{border-color:var(--accent-line);color:var(--accent);background:var(--accent-soft)}
.rk-seg span:hover{background:var(--hover-btn)}
.rk-content{min-width:0}
.rk-tbl{width:100%}.rk-tbl td{padding:3px 4px}.rk-tbl td .in{padding:4px 8px}
.rk-prev{max-height:110px;overflow:auto;white-space:pre-wrap;word-break:break-all;background:var(--bg-term);padding:8px 10px;border-radius:5px;font-size:11.5px}
.rk-acts{white-space:nowrap;text-align:right}
.rk-acts .kf-mini{margin-left:4px;font-size:13px}
.rk-acts .kf-mini.r{color:var(--red)}
.rk-addrow{display:flex;gap:8px;align-items:center;padding:8px 16px}
.rk-strbox{display:flex;flex-direction:column;height:100%}
.rk-str{flex:1;min-height:120px;border:none!important;border-radius:0!important;background:var(--bg-term)!important;resize:none!important;padding:12px 16px!important;font-size:12.5px!important;line-height:1.55}
'''
p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
if '/* redis structured edit */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
