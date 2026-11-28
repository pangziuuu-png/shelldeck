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
    ("import { NacosTab } from './tabs/nacos';",
     "import { NacosTab } from './tabs/nacos';\nimport { EsTab } from './tabs/es';\nimport { ZkTab } from './tabs/zk';"),
    ("c.type === 'nacos' ? new NacosTab(c) : new SqlTab(c);",
     "c.type === 'nacos' ? new NacosTab(c) : c.type === 'es' ? new EsTab(c) : c.type === 'zk' ? new ZkTab(c) : new SqlTab(c);"),
])
patch('src/renderer/util.ts', [
    ("  nacos: ['NC', 'ty-nc'],\n};", "  nacos: ['NC', 'ty-nc'],\n  es: ['ES', 'ty-es'],\n  zk: ['ZK', 'ty-zk'],\n};"),
])
patch('src/renderer/connEditor.ts', [
    ("['kafka', 'Kafka'], ['nacos', 'Nacos']]", "['kafka', 'Kafka'], ['nacos', 'Nacos'], ['es', 'Elasticsearch'], ['zk', 'ZooKeeper']]"),
    ("        if (v === 'nacos' && !c.nacos) c.nacos = { contextPath: '/nacos' };",
     "        if (v === 'nacos' && !c.nacos) c.nacos = { contextPath: '/nacos' };\n"
     "        if (v === 'es' && !c.es) c.es = { auth: 'basic' };\n"
     "        if (v === 'es' && (!c.username || c.username === 'root' || c.username === 'postgres' || c.username === 'nacos')) c.username = 'elastic';\n"
     "        if (v === 'zk') { if (!c.zk) c.zk = {}; c.username = ''; }"),
    ("      t === 'nacos' && row('上下文路径',",
     "      t === 'es' && row('认证', radio([['basic', '用户名密码'], ['apikey', 'API Key'], ['none', '无']], c.es?.auth ?? 'basic', (v) => { c.es = { auth: v as any }; draw(); })),\n"
     "      t === 'zk' && row('其他节点', h('textarea', { class: 'in', rows: 2, placeholder: '可选，每行一个 host:port，如 10.20.1.22:2181', value: (c.zk?.servers ?? []).filter((s) => s !== `${c.host}:${c.port}`).join('\\n'), oninput: (e: any) => { const extra = e.target.value.split(/\\s+/).filter(Boolean); c.zk = { ...c.zk, servers: extra.length ? [`${c.host}:${c.port}`, ...extra] : undefined }; } })),\n"
     "      t === 'zk' && row('Chroot', h('input', { class: 'in mono', placeholder: '可选，如 /kafka', value: c.zk?.chroot ?? '', oninput: (e: any) => (c.zk = { ...c.zk, chroot: e.target.value.trim() || undefined }) })),\n"
     "      t === 'nacos' && row('上下文路径',"),
    ("      (t !== 'kafka' || c.kafka?.sasl !== 'none') && row(",
     "      (t !== 'kafka' || c.kafka?.sasl !== 'none') && !(t === 'es' && c.es?.auth !== 'basic') && row("),
    ("t === 'kafka' ? 'SASL 用户' : '用户名',", "t === 'kafka' ? 'SASL 用户' : t === 'zk' ? 'digest 用户' : '用户名',"),
    ("t === 'nacos' ? '未开启鉴权可留空' : '')),", "t === 'nacos' ? '未开启鉴权可留空' : t === 'zk' ? '可选，未设置 ACL 可留空' : '')),"),
    ("        : t === 'kafka' && c.kafka?.sasl === 'none' ? null : row('密码', pw),",
     "        : t === 'kafka' && c.kafka?.sasl === 'none' ? null : t === 'es' && c.es?.auth === 'none' ? null : row(t === 'es' && c.es?.auth === 'apikey' ? 'API Key' : '密码', pw),"),
])
patch('src/renderer/panels.ts', [
    ("['sql', 'SQL'], ['kafka', 'Kafka']];", "['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']];"),
    ("['sql', 'SQL'], ['kafka', 'Kafka']].map(", "['sql', 'SQL'], ['kafka', 'Kafka'], ['es', 'ES'], ['zk', 'ZK']].map("),
])
patch('src/main/commands.ts', [
    ("const SEEDS: Seed[] = [\n",
     "const SEEDS: Seed[] = [\n"
     "  ['b-es-health', 'es', '集群健康', 'GET _cluster/health'],\n"
     "  ['b-es-explain', 'es', '分片为什么没分配', 'GET _cluster/allocation/explain'],\n"
     "  ['b-es-big', 'es', '索引按大小排行', 'GET _cat/indices?v&s=store.size:desc&h=index,health,docs.count,store.size'],\n"
     "  ['b-es-disk', 'es', '各节点磁盘', 'GET _cat/allocation?v'],\n"
     "  ['b-es-tasks', 'es', '正在执行的任务', 'GET _cat/tasks?v&detailed'],\n"
     "  ['b-es-rep0', 'es', '索引副本改为 0', 'PUT ${index}/_settings {\"index\":{\"number_of_replicas\":0}}'],\n"
     "  ['b-zk-stat', 'zk', '查看节点状态', 'echo stat | nc ${host} 2181'],\n"
     "  ['b-zk-mntr', 'zk', '监控指标', 'echo mntr | nc ${host} 2181'],\n"
     "  ['b-zk-cli', 'zk', '进入 zkCli', 'zkCli.sh -server ${host}:2181'],\n"
     "  ['b-zk-acl', 'zk', '查看节点 ACL', 'getAcl ${path}'],\n"),
])

css = '''
/* elasticsearch */
.es-pane{display:grid;grid-template-columns:240px minmax(0,1fr)}
.es-work{display:grid;grid-template-columns:minmax(0,1fr) minmax(360px,42%);min-height:0}
.es-work .kf-main{min-width:0}
.hc{display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:6px}
.es-q{border-left:1px solid var(--line);background:var(--bg-1);display:grid;grid-template-rows:40px 40px minmax(140px,38%) 32px minmax(0,1fr);min-height:0;min-width:0}
.es-qh{display:flex;align-items:center;gap:8px;padding:0 12px;border-bottom:1px solid var(--line)}
.es-qbar{display:flex;align-items:center;gap:6px;padding:0 8px;border-bottom:1px solid var(--line-2)}
.es-meth{width:84px;font-weight:600;color:var(--tag-blue)}
.es-qbar .btn{white-space:nowrap}
.es-edw{display:grid;grid-template-rows:minmax(0,1fr) auto;min-height:0;background:var(--bg-term)}
.es-ed{resize:none;border:none;outline:none;background:var(--bg-term);color:var(--text);padding:10px 12px;font-size:12.5px;line-height:1.6;tab-size:2;min-height:0}
.es-edt{display:flex;gap:6px;align-items:flex-start;padding:4px 8px;border-top:1px solid var(--line-2);max-height:56px;overflow:auto}
.es-fields{display:flex;flex-wrap:wrap;gap:4px}
.es-f{font-size:11px;padding:0 6px;border:1px solid var(--line-3);border-radius:3px;color:var(--text-code);cursor:pointer}.es-f:hover{background:var(--hover-btn)}
.es-rh{display:flex;align-items:center;gap:12px;padding:0 12px;border-top:1px solid var(--line);border-bottom:1px solid var(--line);font-size:12px;white-space:nowrap;overflow:hidden}
.es-rh>span{cursor:pointer;color:var(--text-2)}.es-rh .on{color:var(--text-hi);box-shadow:inset 0 -2px 0 var(--accent);padding:7px 0}
.es-res{overflow:auto;min-height:0;font-size:12px}
.es-tbl td,.es-tbl th{padding:5px 10px;white-space:nowrap;font-size:11.5px}
.es-json{padding:10px 12px;white-space:pre-wrap;word-break:break-all;font-family:Consolas,monospace;font-size:12px;line-height:1.5;color:var(--text-code)}
.es-hist{position:fixed;z-index:50;width:440px;max-height:380px;overflow:auto;background:var(--bg-4);border:1px solid var(--line-3);border-radius:8px;box-shadow:0 12px 40px var(--shadow)}
.es-hi{display:flex;gap:8px;align-items:center;padding:7px 12px;cursor:pointer;font-size:12px;border-bottom:1px solid var(--line-2)}.es-hi:hover{background:var(--hover)}
.es-hi .mono{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.es-hi small{flex:none}
.meth-s{flex:0 0 52px!important;color:var(--tag-blue);font-weight:600}

/* zookeeper */
.zk-pane{display:grid;grid-template-columns:270px minmax(0,1fr)}
.zk-tree{border-right:1px solid var(--line);background:var(--bg-1);overflow:auto;padding:8px 6px;font-size:12.5px}
.zk-n{cursor:pointer;font-family:Consolas,monospace;font-size:12.5px;padding-top:3px;padding-bottom:3px;min-width:0;gap:5px}
.zk-n:hover{background:var(--hover)}
.zk-n .nm{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.zk-tw{width:12px;flex:none;color:var(--text-3);text-align:center}
.eph{white-space:nowrap;flex:none;font-size:10px;color:var(--tag-purple);border:1px solid var(--tag-purple-bg);border-radius:3px;padding:0 4px;font-family:"Segoe UI","Microsoft YaHei",sans-serif}
.zk-sr{border:1px solid var(--line);border-radius:6px;margin:0 4px 8px;padding:4px 0;max-height:240px;overflow:auto}
.zk-work{display:grid;grid-template-columns:minmax(0,1fr) 300px;min-height:0}
.zk-main{min-width:0}
.zk-path{font-family:Consolas,monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:100%}
.zk-body{display:flex;flex-direction:column;gap:10px;min-height:0;flex:1}
.zk-cols{display:grid;grid-template-columns:minmax(0,1fr) 270px;gap:12px;min-height:0;flex:1}
.zk-data{display:flex;flex-direction:column;overflow:hidden;min-height:0}
.zk-data .nc-ta{border-radius:0 0 8px 8px}
.edh{display:flex;align-items:center;gap:8px;padding:8px 12px;border-bottom:1px solid var(--line);font-size:12px;flex-wrap:wrap}
.edh .on{color:var(--text-hi);background:var(--sel-soft);border-radius:4px;padding:2px 8px}.edh .btn{cursor:pointer;padding:2px 10px}
.zk-props{display:flex;flex-direction:column;align-self:start}
.kv{display:grid;grid-template-columns:96px 1fr;font-size:12px;padding:10px 14px;gap:6px 8px}
.kv span:nth-child(odd){color:var(--text-3)}.kv span:nth-child(even){font-family:Consolas,monospace;word-break:break-all}
.ch{font-size:12px;padding:8px 14px;border-top:1px solid var(--line-2)}
.zk-right{border-left:1px solid var(--line);background:var(--bg-1);display:flex;flex-direction:column;min-height:0;overflow:auto}
.zk-right .rh{display:flex;align-items:center;padding:0 14px;height:42px;gap:8px;border-bottom:1px solid var(--line);flex:none}
.srv{padding:10px 14px;border-bottom:1px solid var(--line-2);font-size:12px;cursor:pointer}.srv.on{background:var(--sel-soft)}
.srv .t{display:flex;align-items:center;gap:8px;color:var(--text-hi);margin-bottom:6px}
.srv .g2{display:grid;grid-template-columns:repeat(3,1fr);gap:4px;color:var(--text-2);font-size:11.5px}
.srv .g2 b{display:block;color:var(--text);font-weight:500;font-family:Consolas,monospace}
.p-b{background:var(--blue-soft);color:var(--blue)}
.fw{display:flex;flex-wrap:wrap;gap:6px;padding:10px 14px}
.fw span{font-family:Consolas,monospace;font-size:11.5px;padding:2px 8px;border-radius:4px;border:1px solid var(--line-3);color:var(--text-code);cursor:pointer}.fw span:hover{background:var(--hover-btn)}
.zk-out{margin:0 14px;background:var(--bg-term);border-radius:6px;padding:8px 10px;font-size:11.5px;line-height:1.55;color:var(--text-code);white-space:pre-wrap;word-break:break-all;max-height:260px;overflow:auto;flex:none}
.zk-hist{padding:12px 14px;font-size:11.5px;color:var(--text-3);margin-top:auto;line-height:1.7}
'''
patch('src/renderer/app.css', [(".nc-cmp{height:60vh;display:flex;flex-direction:column}", ".nc-cmp{height:60vh;display:flex;flex-direction:column}" + css)])
print('ok')
