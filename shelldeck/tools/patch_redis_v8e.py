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
    ("          h('button', { class: 'btn', onclick: () => this.open(key) }, '⟳ 刷新'),\n"
     "          h('button', { class: 'btn', onclick: () => navigator.clipboard.writeText(key).then(() => toast('已复制 key', 'ok')) }, '复制 key'),\n"
     "          !ro && h('button', { class: 'btn', onclick: () => this.setTtl(key, v.ttl) }, '设置 TTL'),\n"
     "          !ro && h('button', { class: 'btn', onclick: () => this.renameKey(key) }, '重命名'),\n"
     "          !ro && h('button', { class: 'btn dan', onclick: () => this.runLine(`DEL ${quote(key)}`) }, '删除')),",
     "          h('button', { class: 'btn', title: '刷新', onclick: () => this.open(key) }, '⟳', h('span', { class: 'lbl' }, ' 刷新')),\n"
     "          h('button', { class: 'btn', title: '复制 key', onclick: () => navigator.clipboard.writeText(key).then(() => toast('已复制 key', 'ok')) }, '⧉', h('span', { class: 'lbl' }, ' 复制 key')),\n"
     "          !ro && h('button', { class: 'btn', title: '设置 TTL', onclick: () => this.setTtl(key, v.ttl) }, '⏱', h('span', { class: 'lbl' }, ' 设置 TTL')),\n"
     "          !ro && h('button', { class: 'btn', title: '重命名', onclick: () => this.renameKey(key) }, '✎', h('span', { class: 'lbl' }, ' 重命名')),\n"
     "          !ro && h('button', { class: 'btn dan', title: '删除', onclick: () => this.runLine(`DEL ${quote(key)}`) }, '✕', h('span', { class: 'lbl' }, ' 删除'))),"),
])

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
add = r'''
/* redis v8 fixes 3 */
.redis-pane.rp{overflow:hidden}
.ip{width:min(640px,100%)!important;max-width:100%!important}
.det.rp-col{container-type:inline-size}
@container (max-width:620px){.det.rp-col>.rp-top .btn .lbl{display:none}}
'''
if '/* redis v8 fixes 3 */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + add)
print('ok')
