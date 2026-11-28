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
    ("import { SqlTab } from './tabs/sql';", "import { SqlTab } from './tabs/sql';\nimport { KafkaTab } from './tabs/kafka';"),
    ("const tab = c.type === 'ssh' ? new ShellTab(c) : c.type === 'redis' ? new RedisTab(c) : new SqlTab(c);",
     "const tab = c.type === 'ssh' ? new ShellTab(c) : c.type === 'redis' ? new RedisTab(c) : c.type === 'kafka' ? new KafkaTab(c) : new SqlTab(c);"),
])

patch('src/renderer/util.ts', [
    ("  pg: ['PG', 'ty-pg'],\n};", "  pg: ['PG', 'ty-pg'],\n  kafka: ['KFK', 'ty-kfk'],\n};"),
])

patch('src/renderer/connEditor.ts', [
    ("[['ssh', 'SSH / SFTP'], ['redis', 'Redis'], ['mysql', 'MySQL'], ['pg', 'PostgreSQL']]",
     "[['ssh', 'SSH / SFTP'], ['redis', 'Redis'], ['mysql', 'MySQL'], ['pg', 'PostgreSQL'], ['kafka', 'Kafka']]"),
    ("        if (v === 'redis') c.username = '';",
     "        if (v === 'redis' || v === 'kafka') c.username = '';\n        if (v === 'kafka' && !c.kafka) c.kafka = { sasl: 'none' };"),
    ("      (t === 'mysql' || t === 'pg') && row('数据库',",
     "      t === 'kafka' && row('其他 Broker', h('textarea', { class: 'in', rows: 2, placeholder: '可选，每行一个 host:port。只填上面一个也能自动发现全部 Broker', value: (c.kafka?.brokers ?? []).filter((b) => b !== `${c.host}:${c.port}`).join('\\n'), oninput: (e: any) => { const extra = e.target.value.split(/\\s+/).filter(Boolean); c.kafka!.brokers = extra.length ? [`${c.host}:${c.port}`, ...extra] : undefined; } })),\n"
     "      t === 'kafka' && row('SASL', radio([['none', '无'], ['plain', 'PLAIN'], ['scram-sha-256', 'SCRAM-SHA-256'], ['scram-sha-512', 'SCRAM-SHA-512']], c.kafka?.sasl ?? 'none', (v) => { c.kafka!.sasl = v as any; draw(); })),\n"
     "      (t === 'mysql' || t === 'pg') && row('数据库',"),
    ("      row(t === 'redis' ? 'ACL 用户' : '用户名', inp('username', t === 'redis' ? '可选，Redis 6+' : '')),",
     "      (t !== 'kafka' || c.kafka?.sasl !== 'none') && row(t === 'redis' ? 'ACL 用户' : t === 'kafka' ? 'SASL 用户' : '用户名', inp('username', t === 'redis' ? '可选，Redis 6+' : '')),"),
    ("        : row('密码', pw),",
     "        : t === 'kafka' && c.kafka?.sasl === 'none' ? null : row('密码', pw),"),
])

patch('src/renderer/panels.ts', [
    ("['redis', 'Redis'], ['sql', 'SQL']];", "['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka']];"),
    ("[['linux', 'Linux'], ['redis', 'Redis'], ['sql', 'SQL']].map(", "[['linux', 'Linux'], ['redis', 'Redis'], ['sql', 'SQL'], ['kafka', 'Kafka']].map("),
])

patch('src/main/commands.ts', [
    ("const SEEDS: Seed[] = [\n",
     "const SEEDS: Seed[] = [\n"
     "  ['b-kafka-lag', 'kafka', '查看消费组积压', 'kafka-consumer-groups.sh --bootstrap-server ${broker} --describe --group ${group}'],\n"
     "  ['b-kafka-topics', 'kafka', 'Topic 列表', 'kafka-topics.sh --bootstrap-server ${broker} --list'],\n"
     "  ['b-kafka-desc', 'kafka', '查看 Topic 分区与副本', 'kafka-topics.sh --bootstrap-server ${broker} --describe --topic ${topic}'],\n"
     "  ['b-kafka-under', 'kafka', '副本不同步的分区', 'kafka-topics.sh --bootstrap-server ${broker} --describe --under-replicated-partitions'],\n"
     "  ['b-kafka-reset', 'kafka', '重置消费组到指定时间', 'kafka-consumer-groups.sh --bootstrap-server ${broker} --group ${group} --topic ${topic} --reset-offsets --to-datetime ${time} --execute'],\n"
     "  ['b-kafka-tail', 'kafka', '消费最新消息（不提交）', 'kafka-console-consumer.sh --bootstrap-server ${broker} --topic ${topic} --max-messages 20 --property print.key=true --property print.timestamp=true'],\n"
     "  ['b-kafka-cfg', 'kafka', '查看 Topic 配置', 'kafka-configs.sh --bootstrap-server ${broker} --describe --entity-type topics --entity-name ${topic}'],\n"
     "  ['b-kafka-retention', 'kafka', '修改消息保留时间', 'kafka-configs.sh --bootstrap-server ${broker} --alter --entity-type topics --entity-name ${topic} --add-config retention.ms=${ms}'],\n"),
])
print('ok')
