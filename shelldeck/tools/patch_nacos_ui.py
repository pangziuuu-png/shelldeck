import io


def patch(p, pairs):
    s = io.open(p, encoding='utf8').read()
    for a, b in pairs:
        if b in s:
            continue
        assert a in s, (p, a)
        s = s.replace(a, b, 1)
    io.open(p, 'w', encoding='utf8').write(s)


patch('src/renderer/main.ts', [
    ("import { KafkaTab } from './tabs/kafka';", "import { KafkaTab } from './tabs/kafka';\nimport { NacosTab } from './tabs/nacos';"),
    ("c.type === 'kafka' ? new KafkaTab(c) : new SqlTab(c);", "c.type === 'kafka' ? new KafkaTab(c) : c.type === 'nacos' ? new NacosTab(c) : new SqlTab(c);"),
])
patch('src/renderer/util.ts', [
    ("  kafka: ['KFK', 'ty-kfk'],\n};", "  kafka: ['KFK', 'ty-kfk'],\n  nacos: ['NC', 'ty-nc'],\n};"),
])
patch('src/renderer/connEditor.ts', [
    ("['pg', 'PostgreSQL'], ['kafka', 'Kafka']]", "['pg', 'PostgreSQL'], ['kafka', 'Kafka'], ['nacos', 'Nacos']]"),
    ("        if (v === 'kafka' && !c.kafka) c.kafka = { sasl: 'none' };",
     "        if (v === 'kafka' && !c.kafka) c.kafka = { sasl: 'none' };\n        if (v === 'nacos' && !c.nacos) c.nacos = { contextPath: '/nacos' };\n        if (v === 'nacos' && (!c.username || c.username === 'root' || c.username === 'postgres')) c.username = 'nacos';"),
    ("      (t === 'mysql' || t === 'pg') && row('数据库',",
     "      t === 'nacos' && row('上下文路径', h('input', { class: 'in mono', value: c.nacos?.contextPath ?? '/nacos', oninput: (e: any) => (c.nacos = { ...c.nacos, contextPath: e.target.value }) })),\n"
     "      (t === 'mysql' || t === 'pg') && row('数据库',"),
    ("t === 'kafka' ? 'SASL 用户' : '用户名', inp('username', t === 'redis' ? '可选，Redis 6+' : '')),",
     "t === 'kafka' ? 'SASL 用户' : '用户名', inp('username', t === 'redis' ? '可选，Redis 6+' : t === 'nacos' ? '未开启鉴权可留空' : '')),"),
])
patch('src/renderer/base.css', [
    (".ty-zk{", ".ty-nc{background:var(--tag-cyan-bg);color:var(--tag-cyan)}.ty-zk{"),
])
patch('src/renderer/app.css', [
    (".kf-plan th,.kf-plan td{padding:5px 10px}", """.kf-plan th,.kf-plan td{padding:5px 10px}

/* nacos */
.nacos-pane{display:grid;grid-template-columns:200px 280px minmax(0,1fr)}
.nc-side{border-right:1px solid var(--line);background:var(--bg-1);overflow:auto;padding:8px 6px;font-size:12.5px}
.nc-side .h{cursor:pointer;min-width:0}.nc-side .h:hover{background:var(--hover)}.nc-side .h .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nc-side .grp{margin-top:6px}
.nc-list{border-right:1px solid var(--line);background:var(--bg-1);display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0}
.nc-lt{padding:10px;border-bottom:1px solid var(--line);display:flex;flex-direction:column;gap:8px}.nc-lt .in{flex:1;min-width:0}
.nc-items{overflow:auto;min-height:0}
.nc-it{padding:8px 12px;border-bottom:1px solid var(--line-2);display:flex;flex-direction:column;gap:3px;cursor:pointer}
.nc-it:hover{background:var(--hover)}.nc-it.on{background:var(--sel)}
.nc-it .n{display:flex;align-items:center;gap:6px;font-size:12.5px;min-width:0}.nc-it .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.nc-it.on .n{color:var(--text-hi)}
.nc-it small{color:var(--text-3);font-size:11px}
.fmt{font-size:10px;padding:0 5px;border-radius:3px;background:var(--blue-soft);color:var(--text-code);margin-left:auto;flex:none}
.nc-main{display:flex;flex-direction:column;min-height:0;min-width:0;overflow:hidden}
.nc-eh{display:flex;align-items:center;gap:12px;padding:10px 16px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.nc-eh .k{font-size:14px;color:var(--text-hi)}.nc-eh .btn{cursor:pointer}
.nc-main .kf-sub{padding:0 10px}
.nc-body{display:flex;flex-direction:column;min-height:0;flex:1}
.nc-ta{flex:1;min-height:0;resize:none;border:none;outline:none;background:var(--bg-term);color:var(--text);padding:12px 16px;font-size:12.5px;line-height:1.6;tab-size:2}
.nc-ef{display:flex;align-items:center;gap:12px;padding:8px 16px;border-top:1px solid var(--line);background:var(--bg-1);flex-wrap:wrap}
.nc-ef .btn{cursor:pointer}
.nc-diff{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);flex:1;min-height:0}
.nc-dcol{display:grid;grid-template-rows:auto minmax(0,1fr);min-height:0;border-right:1px solid var(--line)}
.nc-dh{padding:6px 12px;font-size:11.5px;color:var(--text-2);background:var(--bg-1);border-bottom:1px solid var(--line-2)}
.nc-dp{overflow:auto;font-family:Consolas,monospace;font-size:12.5px;line-height:1.65;background:var(--bg-term)}
.nc-ln{white-space:pre;padding-right:10px}.nc-ln i{display:inline-block;width:40px;font-style:normal;color:var(--line-4);text-align:right;padding-right:10px;user-select:none}
.nc-ln.del{background:var(--red-bg)}.nc-ln.add{background:var(--accent-bg)}.nc-ln.pad{background:var(--bg-1)}
.nc-hist{display:grid;grid-template-columns:220px minmax(0,1fr);flex:1;min-height:0}
.nc-hl{overflow:auto;border-right:1px solid var(--line);background:var(--bg-1)}
.nc-hv{display:flex;flex-direction:column;min-height:0}
.nc-pop .pr{display:flex;justify-content:space-between;font-size:12.5px;padding:4px 0}
.nc-cmp{height:60vh;display:flex;flex-direction:column}"""),
])
print('ok')
