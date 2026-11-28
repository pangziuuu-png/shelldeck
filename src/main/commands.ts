import { CommandItem } from './types';

type Seed = [id: string, category: CommandItem['category'], title: string, body: string];

const SEEDS: Seed[] = [
  ['b-es-health', 'es', '集群健康', 'GET _cluster/health'],
  ['b-es-explain', 'es', '分片为什么没分配', 'GET _cluster/allocation/explain'],
  ['b-es-big', 'es', '索引按大小排行', 'GET _cat/indices?v&s=store.size:desc&h=index,health,docs.count,store.size'],
  ['b-es-disk', 'es', '各节点磁盘', 'GET _cat/allocation?v'],
  ['b-es-tasks', 'es', '正在执行的任务', 'GET _cat/tasks?v&detailed'],
  ['b-es-rep0', 'es', '索引副本改为 0', 'PUT ${index}/_settings {"index":{"number_of_replicas":0}}'],
  ['b-zk-stat', 'zk', '查看节点状态', 'echo stat | nc ${host} 2181'],
  ['b-zk-mntr', 'zk', '监控指标', 'echo mntr | nc ${host} 2181'],
  ['b-zk-cli', 'zk', '进入 zkCli', 'zkCli.sh -server ${host}:2181'],
  ['b-zk-acl', 'zk', '查看节点 ACL', 'getAcl ${path}'],
  ['b-kafka-lag', 'kafka', '查看消费组积压', 'kafka-consumer-groups.sh --bootstrap-server ${broker} --describe --group ${group}'],
  ['b-kafka-topics', 'kafka', 'Topic 列表', 'kafka-topics.sh --bootstrap-server ${broker} --list'],
  ['b-kafka-desc', 'kafka', '查看 Topic 分区与副本', 'kafka-topics.sh --bootstrap-server ${broker} --describe --topic ${topic}'],
  ['b-kafka-under', 'kafka', '副本不同步的分区', 'kafka-topics.sh --bootstrap-server ${broker} --describe --under-replicated-partitions'],
  ['b-kafka-reset', 'kafka', '重置消费组到指定时间', 'kafka-consumer-groups.sh --bootstrap-server ${broker} --group ${group} --topic ${topic} --reset-offsets --to-datetime ${time} --execute'],
  ['b-kafka-tail', 'kafka', '消费最新消息（不提交）', 'kafka-console-consumer.sh --bootstrap-server ${broker} --topic ${topic} --max-messages 20 --property print.key=true --property print.timestamp=true'],
  ['b-kafka-cfg', 'kafka', '查看 Topic 配置', 'kafka-configs.sh --bootstrap-server ${broker} --describe --entity-type topics --entity-name ${topic}'],
  ['b-kafka-retention', 'kafka', '修改消息保留时间', 'kafka-configs.sh --bootstrap-server ${broker} --alter --entity-type topics --entity-name ${topic} --add-config retention.ms=${ms}'],
  ['b-linux-df', 'linux', '查看磁盘占用', 'df -h'],
  ['b-linux-du', 'linux', '目录大小排行', 'du -sh ${dir}/* 2>/dev/null | sort -rh | head -20'],
  ['b-linux-port', 'linux', '查看端口占用', 'ss -lntp | grep ${port}'],
  ['b-linux-mem', 'linux', '内存与负载', 'free -h && uptime'],
  ['b-linux-top', 'linux', 'CPU 占用前 10 进程', 'ps aux --sort=-%cpu | head -11'],
  ['b-linux-tail', 'linux', '跟踪日志', 'tail -f -n 200 ${file}'],
  ['b-linux-grep', 'linux', '日志搜索关键字', 'grep -n --color "${keyword}" ${file} | tail -50'],
  ['b-linux-svc', 'linux', '查看服务状态', 'systemctl status ${service} --no-pager'],
  ['b-linux-jvm', 'linux', 'Java 进程列表', 'jps -lv'],
  ['b-linux-docker', 'linux', '容器列表', 'docker ps -a --format "table {{.Names}}\\t{{.Status}}\\t{{.Ports}}"'],
  ['b-linux-net', 'linux', '测试端口连通', 'timeout 3 bash -c "</dev/tcp/${host}/${port}" && echo OK || echo FAIL'],
  // tcpdump: packet capture. All bounded (-c / timeout) so a capture can't run forever or fill the disk;
  // -nn skips DNS/port-name lookups (faster, and no extra traffic). Needs root (or CAP_NET_RAW).
  ['b-tcpdump-ifaces', 'tcpdump', '列出可抓包的网卡', 'tcpdump -D'],
  ['b-tcpdump-port', 'tcpdump', '抓某个端口的包（看有没有请求进来）', 'tcpdump -i any -nn -c 50 port ${port}'],
  ['b-tcpdump-host', 'tcpdump', '抓和某台机器之间的包', 'tcpdump -i any -nn -c 50 host ${host}'],
  ['b-tcpdump-host-port', 'tcpdump', '抓某台机器的某个端口', 'tcpdump -i any -nn -c 50 host ${host} and port ${port}'],
  ['b-tcpdump-syn', 'tcpdump', '只看建连请求（SYN），排查连不上', "tcpdump -i any -nn -c 50 'port ${port} and tcp[tcpflags] & (tcp-syn) != 0 and tcp[tcpflags] & (tcp-ack) == 0'"],
  ['b-tcpdump-rst', 'tcpdump', '只看被拒绝/重置（RST），排查连接被断', "tcpdump -i any -nn -c 50 'port ${port} and tcp[tcpflags] & (tcp-rst) != 0'"],
  ['b-tcpdump-http', 'tcpdump', '看 HTTP 请求内容（明文）', "tcpdump -i any -nn -A -s 0 -c 30 'tcp port ${port} and (((ip[2:2] - ((ip[0]&0xf)<<2)) - ((tcp[12]&0xf0)>>2)) != 0)'"],
  ['b-tcpdump-dns', 'tcpdump', '看 DNS 查询（域名解析问题）', 'tcpdump -i any -nn -c 30 port 53'],
  ['b-tcpdump-icmp', 'tcpdump', '看 ping（ICMP）是否到达', 'tcpdump -i any -nn -c 20 icmp'],
  ['b-tcpdump-save', 'tcpdump', '抓包存文件（60 秒，给 Wireshark 看）', 'timeout 60 tcpdump -i any -nn -s 0 -w /tmp/${name}.pcap port ${port}; ls -lh /tmp/${name}.pcap'],
  ['b-tcpdump-rotate', 'tcpdump', '长时间抓包（最多 30 分钟，每 100MB 一个文件，最多 5 个）', 'timeout 1800 tcpdump -i any -nn -s 0 -C 100 -W 5 -w /tmp/${name}.pcap port ${port}; ls -lh /tmp/${name}.pcap*'],
  ['b-tcpdump-read', 'tcpdump', '读取抓包文件', 'tcpdump -nn -r ${file} | head -100'],
  ['b-tcpdump-mysql', 'tcpdump', '看 MySQL 连接（3306）', 'tcpdump -i any -nn -c 50 port 3306'],
  ['b-tcpdump-redis', 'tcpdump', '看 Redis 命令（6379，明文）', 'tcpdump -i any -nn -A -s 0 -c 30 port 6379'],
  ['b-tcpdump-count', 'tcpdump', '统计 10 秒内各来源 IP 的包数', "timeout 10 tcpdump -i any -nn -q port ${port} 2>/dev/null | awk '{print $3}' | cut -d. -f1-4 | sort | uniq -c | sort -rn | head -20"],
  ['b-redis-info', 'redis', '内存与命中率', 'INFO memory'],
  ['b-redis-stats', 'redis', '命中统计', 'INFO stats'],
  ['b-redis-slow', 'redis', '慢查询 Top 20', 'SLOWLOG GET 20'],
  ['b-redis-clients', 'redis', '客户端列表', 'CLIENT LIST'],
  ['b-redis-dbsize', 'redis', 'Key 数量', 'DBSIZE'],
  ['b-redis-ttl', 'redis', '查看 TTL', 'TTL ${key}'],
  ['b-redis-mem', 'redis', 'Key 占用内存', 'MEMORY USAGE ${key}'],
  ['b-sql-my-proc', 'sql', 'MySQL 当前会话', 'SHOW FULL PROCESSLIST'],
  ['b-sql-my-lock', 'sql', 'MySQL 锁等待', 'SELECT * FROM performance_schema.data_lock_waits'],
  ['b-sql-my-size', 'sql', 'MySQL 表大小排行', "SELECT table_schema, table_name, ROUND((data_length+index_length)/1024/1024,2) AS mb FROM information_schema.tables WHERE table_schema='${db}' ORDER BY mb DESC LIMIT 20"],
  ['b-sql-my-slow', 'sql', 'MySQL 慢查询配置', "SHOW VARIABLES LIKE 'slow_query%'"],
  ['b-sql-pg-act', 'sql', 'PG 当前会话', "SELECT pid, usename, state, now()-query_start AS dur, left(query,80) AS query FROM pg_stat_activity WHERE state <> 'idle' ORDER BY dur DESC"],
  ['b-sql-pg-lock', 'sql', 'PG 锁等待', 'SELECT pid, pg_blocking_pids(pid) AS blocked_by, left(query,80) FROM pg_stat_activity WHERE cardinality(pg_blocking_pids(pid)) > 0'],
  ['b-sql-pg-size', 'sql', 'PG 表大小排行', 'SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS size FROM pg_catalog.pg_statio_user_tables ORDER BY pg_total_relation_size(relid) DESC LIMIT 20'],
];

export function builtinCommands(): CommandItem[] {
  return SEEDS.map(([id, category, title, body]) => ({
    id,
    category,
    title,
    body,
    favorite: false,
    builtin: true,
    owner: 'shared',
  }));
}

const VAR = /\$\{([a-zA-Z_][\w]*)\}/g;

export function commandVars(body: string): string[] {
  return [...new Set([...body.matchAll(VAR)].map((m) => m[1]))];
}

export function fillCommand(body: string, values: Record<string, string>): string {
  return body.replace(VAR, (m, name: string) => (name in values ? values[name] : m));
}
