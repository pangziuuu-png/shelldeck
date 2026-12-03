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

const SQL_READ = /^(SELECT|SHOW|DESC|DESCRIBE|EXPLAIN|WITH|USE|VALUES|TABLE)\b/;

/**
 * Session variables that only change how this session reads or displays data. Anything else under
 * SET is treated as a write, so the list stays short on purpose.
 */
const SET_SAFE = new Set([
  // MySQL
  'NAMES', 'CHARACTER', 'CHARSET', 'CHARACTER_SET_CLIENT', 'CHARACTER_SET_RESULTS', 'CHARACTER_SET_CONNECTION', 'COLLATION_CONNECTION',
  'TIME_ZONE', 'SQL_SELECT_LIMIT', 'MAX_EXECUTION_TIME', 'NET_READ_TIMEOUT', 'NET_WRITE_TIMEOUT', 'GROUP_CONCAT_MAX_LEN',
  'PROFILING', 'SQL_MODE', 'OPTIMIZER_SWITCH', 'LC_TIME_NAMES', 'DIV_PRECISION_INCREMENT',
  // PostgreSQL
  'SEARCH_PATH', 'SCHEMA', 'TIMEZONE', 'TIME ZONE', 'DATESTYLE', 'INTERVALSTYLE', 'CLIENT_ENCODING', 'STATEMENT_TIMEOUT',
  'LOCK_TIMEOUT', 'IDLE_IN_TRANSACTION_SESSION_TIMEOUT', 'EXTRA_FLOAT_DIGITS', 'BYTEA_OUTPUT', 'APPLICATION_NAME', 'WORK_MEM', 'ENABLE_SEQSCAN',
]);

function checkSet(s: string): Verdict {
  const deny = (reason: string): Verdict => ({ write: true, danger: true, reason });
  if (/^SET\s+(GLOBAL|PERSIST|PERSIST_ONLY)\b|@@(GLOBAL|PERSIST|PERSIST_ONLY)\./.test(s)) return deny('SET GLOBAL / PERSIST 会修改整个数据库实例的配置');
  if (/^SET\s+(SESSION\s+|LOCAL\s+)?(TRANSACTION|CHARACTERISTICS)\b/.test(s) || /\bTRANSACTION_READ_ONLY\b|\bTX_READ_ONLY\b|\bDEFAULT_TRANSACTION_READ_ONLY\b|\bTRANSACTION_READ_ONLY\b/.test(s)) {
    return deny('修改事务属性可能把只读会话改回可写');
  }
  if (/^SET\s+(SESSION\s+|LOCAL\s+)?(ROLE|SESSION\s+AUTHORIZATION|DEFAULT\s+ROLE|PASSWORD)\b/.test(s)) return deny('切换角色或修改密码会改变权限');
  // MySQL user variables (SET @x = …) only live in this session.
  const body = s.replace(/^SET\s+(SESSION\s+|LOCAL\s+)?/, '');
  const names = body.split(',').map((p) => p.trim().replace(/^@@(SESSION\.|LOCAL\.)?/, '').split(/\s*(=|:=|\bTO\b)\s*/)[0].trim());
  if (names.every((n) => n.startsWith('@') || SET_SAFE.has(n) || /^(NAMES|CHARACTER SET|TIME ZONE)\b/.test(n))) return SAFE;
  return { write: true, danger: false, reason: `SET ${names.find((n) => !n.startsWith('@') && !SET_SAFE.has(n)) ?? ''} 会修改会话设置` };
}

/** SELECT forms with side effects: [pattern, reason, danger]. Checked on the normalized statement. */
const SELECT_EFFECT: [RegExp, string, boolean][] = [
  [/\bFOR\s+(UPDATE|SHARE|NO\s+KEY\s+UPDATE|KEY\s+SHARE)\b|\bLOCK\s+IN\s+SHARE\s+MODE\b/, 'SELECT ... FOR UPDATE 会锁住行', false],
  [/\bINTO\s+@|\bINTO\s+(TEMP|TEMPORARY|UNLOGGED)?\s*(TABLE\s+)?[A-Z_"`]/, 'SELECT ... INTO 会写入变量或新表', false],
  [/\b(LOAD_FILE|PG_READ_FILE|PG_READ_BINARY_FILE|PG_LS_DIR|PG_STAT_FILE|LO_IMPORT|LO_EXPORT|LO_FROM_BYTEA|LO_PUT)\s*\(/, '读写数据库服务器上的文件', true],
  [/\b(PG_TERMINATE_BACKEND|PG_CANCEL_BACKEND|PG_RELOAD_CONF|PG_ROTATE_LOGFILE|PG_PROMOTE|PG_SWITCH_WAL|PG_CREATE_RESTORE_POINT)\s*\(/, '会终止其他会话或改变服务器状态', true],
  [/\b(SET_CONFIG|NEXTVAL|SETVAL|PG_ADVISORY_LOCK|PG_ADVISORY_XACT_LOCK|PG_TRY_ADVISORY_LOCK|GET_LOCK|RELEASE_LOCK|RELEASE_ALL_LOCKS|DBLINK|DBLINK_EXEC)\s*\(/, '调用会改状态或加锁的函数', false],
];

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
  if (/\bINTO\s+(OUTFILE|DUMPFILE)\b/.test(s)) return { write: true, danger: true, reason: '在数据库服务器上写文件' };
  // SET: only session-local display / lookup settings count as reads. GLOBAL / PERSIST change the
  // server for everyone; SET TRANSACTION / SESSION CHARACTERISTICS can turn a read-only session
  // back into read-write; SET ROLE / AUTHORIZATION change privileges.
  if (/^SET\b/.test(s)) return checkSet(s);
  // SELECT that writes or interferes: row locks, sequences, server file access, killing sessions.
  if (/^(SELECT|WITH|VALUES|TABLE)\b/.test(s)) {
    const fx = SELECT_EFFECT.find(([re]) => re.test(s));
    if (fx) return { write: true, danger: fx[2], reason: fx[1] };
  }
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
