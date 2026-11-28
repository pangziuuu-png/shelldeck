/**
 * Classifies commands before they run.
 * - write:  modifies data; blocked entirely on read-only connections.
 * - danger: destructive; needs explicit confirmation (typing the connection name).
 */
export interface Verdict {
  write: boolean;
  danger: boolean;
  reason?: string;
}

const SAFE: Verdict = { write: false, danger: false };

/** Split on ; outside quotes so "a;b" in a string literal is not a boundary. */
export function splitStatements(sql: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (q) {
      cur += ch;
      if (ch === q && sql[i - 1] !== '\\') q = null;
    } else if (ch === "'" || ch === '"' || ch === '`') {
      q = ch;
      cur += ch;
    } else if (ch === ';') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** Remove comments and string literals so keywords inside them don't trigger. */
function normalizeSql(stmt: string): string {
  return stmt
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/\s+/g, ' ')
    .trim()
    .toUpperCase();
}

const SQL_READ = /^(SELECT|SHOW|DESC|DESCRIBE|EXPLAIN|WITH|USE|SET|VALUES|TABLE)\b/;

export function checkSql(sql: string): Verdict {
  let result: Verdict = SAFE;
  for (const raw of splitStatements(sql)) {
    const s = normalizeSql(raw);
    if (!s) continue;
    const v = checkOneSql(s);
    if (v.danger) return v;
    if (v.write && !result.write) result = v;
  }
  return result;
}

function checkOneSql(s: string): Verdict {
  // WITH ... DELETE/UPDATE/INSERT is a write even though it starts like a read.
  if (/^WITH\b/.test(s) && /\b(DELETE|UPDATE|INSERT|MERGE)\b/.test(s)) {
    return checkOneSql(s.replace(/^WITH\b[\s\S]*?\)\s*(?=DELETE|UPDATE|INSERT|MERGE)/, ''));
  }
  if (/\bINTO\s+OUTFILE\b/.test(s)) return { write: true, danger: false, reason: '写出文件' };
  if (SQL_READ.test(s)) return SAFE;
  if (/^DROP\b/.test(s)) return { write: true, danger: true, reason: 'DROP 会删除对象及其全部数据' };
  if (/^TRUNCATE\b/.test(s)) return { write: true, danger: true, reason: 'TRUNCATE 会清空整张表' };
  if (/^ALTER\b[\s\S]*\bDROP\b/.test(s)) return { write: true, danger: true, reason: 'ALTER ... DROP 会删除列或约束' };
  if (/^(DELETE|UPDATE)\b/.test(s) && !/\bWHERE\b/.test(s)) {
    return { write: true, danger: true, reason: `不带 WHERE 的 ${s.split(' ')[0]} 会影响全表` };
  }
  return { write: true, danger: false, reason: '修改数据或结构' };
}

const REDIS_DANGER: Record<string, string> = {
  FLUSHALL: 'FLUSHALL 会清空所有库',
  FLUSHDB: 'FLUSHDB 会清空当前库',
  KEYS: 'KEYS 会阻塞 Redis，生产环境请用 SCAN',
  SHUTDOWN: 'SHUTDOWN 会停止 Redis 服务',
  DEBUG: 'DEBUG 可能导致服务卡顿或崩溃',
  'CONFIG SET': 'CONFIG SET 会修改运行配置',
  'CONFIG REWRITE': 'CONFIG REWRITE 会改写配置文件',
  'CLUSTER RESET': 'CLUSTER RESET 会重置集群节点',
  'CLUSTER FORGET': 'CLUSTER FORGET 会移除集群节点',
  'SCRIPT FLUSH': 'SCRIPT FLUSH 会清空脚本缓存',
  'FUNCTION FLUSH': 'FUNCTION FLUSH 会清空函数库',
  MIGRATE: 'MIGRATE 会移动 key 到其他实例',
  'REPLICAOF': 'REPLICAOF 会改变主从关系',
  'SLAVEOF': 'SLAVEOF 会改变主从关系',
};

const REDIS_READ = new Set(
  (
    'GET MGET STRLEN GETRANGE EXISTS TYPE TTL PTTL HGET HGETALL HMGET HKEYS HVALS HLEN HEXISTS HSCAN ' +
    'LRANGE LLEN LINDEX SMEMBERS SCARD SISMEMBER SSCAN SRANDMEMBER ZRANGE ZREVRANGE ZRANGEBYSCORE ' +
    'ZREVRANGEBYSCORE ZCARD ZSCORE ZRANK ZREVRANK ZCOUNT ZSCAN XRANGE XREVRANGE XLEN XINFO SCAN ' +
    'INFO PING ECHO DBSIZE TIME SLOWLOG MEMORY OBJECT CLIENT CONFIG CLUSTER COMMAND LATENCY ROLE DUMP ' +
    'RANDOMKEY BITCOUNT GETBIT PFCOUNT GEOPOS GEODIST GEOSEARCH SELECT KEYS'
  ).split(' '),
);
/** Subcommands that look like reads at the top level but change state. */
const REDIS_SUB_WRITE: Record<string, string[]> = {
  CLIENT: ['KILL', 'PAUSE', 'NO-EVICT', 'SETNAME'],
  CONFIG: ['SET', 'REWRITE', 'RESETSTAT'],
  CLUSTER: ['RESET', 'FORGET', 'FAILOVER', 'MEET', 'ADDSLOTS', 'DELSLOTS', 'SETSLOT', 'REPLICATE'],
  SLOWLOG: ['RESET'],
  MEMORY: ['PURGE'],
  LATENCY: ['RESET'],
};

export function checkRedis(argv: string[]): Verdict {
  if (!argv.length) return SAFE;
  const cmd = argv[0].toUpperCase();
  const sub = (argv[1] ?? '').toUpperCase();
  const two = `${cmd} ${sub}`;
  if (REDIS_DANGER[two]) return { write: true, danger: true, reason: REDIS_DANGER[two] };
  if (REDIS_DANGER[cmd]) return { write: cmd !== 'KEYS', danger: true, reason: REDIS_DANGER[cmd] };
  if (REDIS_SUB_WRITE[cmd]?.includes(sub)) return { write: true, danger: false, reason: `${two} 会修改服务状态` };
  if (REDIS_READ.has(cmd)) return SAFE;
  return { write: true, danger: false, reason: `${cmd} 会修改数据` };
}

const SHELL_DANGER: [RegExp, string][] = [
  [/\brm\s+(-[a-zA-Z]*[rf][a-zA-Z]*\s+)+(\/|~|\*|\/\*|\$HOME)(\s|$)/, 'rm -rf 根目录 / 家目录 / 通配符'],
  [/\brm\s+-[a-zA-Z]*r[a-zA-Z]*f|\brm\s+-[a-zA-Z]*f[a-zA-Z]*r/, 'rm -rf 递归强制删除'],
  [/\bmkfs(\.\w+)?\b/, 'mkfs 会格式化磁盘'],
  [/\bdd\b[^|;]*\bof=\/dev\//, 'dd 写入块设备'],
  [/>\s*\/dev\/(sd|vd|nvme|hd)/, '覆盖写入块设备'],
  [/:\(\)\s*\{\s*:\|:&\s*\};:/, 'fork 炸弹'],
  // Command position only: start of line or after ; && || | or sudo, so `grep reboot log` is fine.
  [/(^|[;&|]\s*|\bsudo\s+)(shutdown|poweroff|halt|reboot|init\s+[06])\b/, '关机或重启'],
  [/\bchmod\s+-R\s+0?777\s+\/(\s|$)/, '递归修改根目录权限'],
  [/\bchown\s+-R\b[^;|]*\s\/(\s|$)/, '递归修改根目录属主'],
  [/\b(iptables|nft)\s+(-F|flush)\b/, '清空防火墙规则'],
  [/\bsystemctl\s+(stop|disable|mask)\s+(sshd?|network|NetworkManager)\b/, '停止 SSH 或网络服务会导致断连'],
];

/** Shell commands are only ever flagged as danger; read-only isn't enforced on a shell. */
export function checkShell(line: string): Verdict {
  const l = line.trim();
  for (const [re, reason] of SHELL_DANGER) if (re.test(l)) return { write: true, danger: true, reason };
  return SAFE;
}

/** redis-cli style tokenizer: supports "double", 'single' quotes and backslash escapes in doubles. */
export function tokenizeRedis(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i])) i++;
    if (i >= line.length) break;
    let tok = '';
    const q = line[i];
    if (q === '"' || q === "'") {
      i++;
      while (i < line.length && line[i] !== q) {
        if (q === '"' && line[i] === '\\' && i + 1 < line.length) {
          const n = line[++i];
          tok += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n;
        } else tok += line[i];
        i++;
      }
      if (line[i] !== q) throw new Error('引号未闭合');
      i++;
    } else {
      while (i < line.length && !/\s/.test(line[i])) tok += line[i++];
    }
    out.push(tok);
  }
  return out;
}
