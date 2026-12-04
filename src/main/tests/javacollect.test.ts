import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseProcList, javaName, buildSteps, gcLogPath, parseFlags, explainFailure, asOwner, toolCmd, LIST_SCRIPT } from '../javacollect';

const LIST = `@@PROC 12874
user=dpaas
rss=4404224
exe=/opt/jdk-17.0.9/bin/java
cwd=/opt/dpaas/gw
cmd=/opt/jdk-17.0.9/bin/java -Xmx8g -Xms8g -Xlog:gc*:file=/opt/dpaas/gw/logs/gc.log -jar /opt/dpaas/gw/dpaas-gateway-1.2.0.jar --spring.profiles.active=prod
hserr=/opt/dpaas/gw/hs_err_pid12874.log\t38912\t1764830832.5
hserr=/opt/dpaas/gw/hs_err_pid9822.log\t40000\t1764744432.1
@@PROC 9341
user=zk
rss=421888
exe=/usr/lib/jvm/java-8-openjdk/jre/bin/java
cwd=/opt/zookeeper
cmd=java -Xmx1g -cp /opt/zookeeper/lib/* org.apache.zookeeper.server.quorum.QuorumPeerMain /opt/zookeeper/conf/zoo.cfg
@@END`;

test('process list: fields, display name, -Xmx, hs_err files', () => {
  const ps = parseProcList(LIST);
  assert.equal(ps.length, 2);
  const gw = ps[0];
  assert.equal(gw.pid, 12874);
  assert.equal(gw.user, 'dpaas');
  assert.equal(gw.name, 'dpaas-gateway.jar', 'version stripped from the jar name');
  assert.equal(gw.rssKb, 4404224);
  assert.equal(gw.xmxMb, 8192);
  assert.equal(gw.cwd, '/opt/dpaas/gw');
  assert.equal(gw.hsErr.length, 2);
  assert.equal(gw.hsErr[0].path, '/opt/dpaas/gw/hs_err_pid12874.log', 'newest first');
  assert.equal(gw.hsErr[0].mtime, 1764830832500);
  // Sorted by memory: the gateway before zookeeper.
  assert.equal(ps[1].name, 'org.apache.zookeeper.server.quorum.QuorumPeerMain');
  assert.equal(ps[1].hsErr.length, 0);
  assert.equal(parseProcList('@@END').length, 0);
});

test('hs_err files of another process in /tmp are not attributed to this pid', () => {
  const ps = parseProcList(`@@PROC 100
user=app
rss=1
cwd=/opt/app
cmd=java -jar a.jar
hserr=/tmp/hs_err_pid999.log\t10\t1764830832.5
hserr=/tmp/hs_err_pid100.log\t10\t1764830832.5
@@END`);
  assert.deepEqual(ps[0].hsErr.map((f) => f.path), ['/tmp/hs_err_pid100.log']);
});

test('javaName', () => {
  assert.equal(javaName('java -jar /opt/x/order-service-2.3.1-SNAPSHOT.jar'), 'order-service.jar');
  assert.equal(javaName('java -Dfoo=bar -cp /a/b.jar:/c/d.jar com.allcam.Main --port 80'), 'com.allcam.Main');
  assert.equal(javaName('/usr/bin/java -Xmx1g -Dnacos.home=/opt com.alibaba.nacos.Nacos'), 'com.alibaba.nacos.Nacos');
  assert.equal(javaName('java -server -Xmx512m'), 'java');
  // -cp value must not be mistaken for the main class.
  assert.equal(javaName('java -cp com.foo.Bar.jar org.real.Main'), 'org.real.Main');
});

test('steps: fixed commands, validated pid, three dumps, no :live histogram', () => {
  const p = parseProcList(LIST)[0];
  const steps = buildSteps(p, 'root', ['threads', 'histo', 'flags', 'hserr', 'gc']);
  assert.deepEqual(steps.filter((s) => s.kind === 'threads').map((s) => s.id), ['td1', 'td2', 'td3']);
  assert.match(steps[0].cmd, /-l 12874/);
  assert.match(steps[0].cmd, /su -s \/bin\/sh 'dpaas' -c/, 'runs as the process owner');
  assert.ok(!/-histo:live/.test(steps.find((s) => s.kind === 'histo')!.cmd), 'never forces a GC on a live JVM');
  assert.match(steps.find((s) => s.kind === 'histo')!.cmd, /jmap/);
  assert.match(steps.find((s) => s.kind === 'flags')!.cmd, /VM\.flags/);
  // Only the real hs_err paths, read-only.
  const hs = steps.filter((s) => s.kind === 'hserr');
  assert.equal(hs.length, 2);
  assert.match(hs[0].cmd, /^head -c \d+ '\/opt\/dpaas\/gw\/hs_err_pid12874\.log'$/);
  assert.match(steps.find((s) => s.kind === 'gc')!.cmd, /tail -c \d+ '\/opt\/dpaas\/gw\/logs\/gc\.log'/);
  // Nothing writes, restarts or kills.
  for (const s of steps) assert.ok(!/\brm\b|\bkill\b|>\s*\/(?!dev\/null)|\bmv\b|\bchmod\b|\bdd\b|heapdump|GC\.run|dump_file/.test(s.cmd), s.cmd);
  assert.deepEqual(buildSteps(p, 'root', []), []);
  assert.throws(() => buildSteps({ ...p, pid: 0 }, 'root', ['threads']), /进程号不对/);
  assert.throws(() => buildSteps({ ...p, user: 'bad; rm -rf /' }, 'me', ['threads']), /用户名不合法/);
});

test('steps: same user needs no su; non-root uses sudo -n', () => {
  const p = parseProcList(LIST)[0];
  assert.ok(!/su |sudo/.test(buildSteps(p, 'dpaas', ['threads'])[0].cmd));
  assert.match(buildSteps(p, 'ops', ['threads'])[0].cmd, /sudo -n -u 'dpaas'/);
  assert.equal(asOwner({ user: '' }, 'root', 'x'), 'x');
});

test('tool path: prefers the JDK of the target process, JDK 8 jre/bin layout, PATH fallback', () => {
  const c = toolCmd({ exe: '/opt/jdk-17/bin/java' }, 'jstack');
  assert.match(c, /'\/opt\/jdk-17\/bin\/jstack'/);
  assert.match(c, /command -v jstack/);
  assert.match(toolCmd({ exe: '/usr/lib/jvm/java-8/jre/bin/java' }, 'jmap'), /'\/usr\/lib\/jvm\/java-8\/bin\/jmap'/);
  // A funny exe path is ignored rather than injected.
  assert.ok(!/weird/.test(toolCmd({ exe: "/opt/weird';rm -rf /;'/bin/java" }, 'jcmd')));
});

test('gcLogPath: JDK 9+ and JDK 8 flags, relative to cwd, skips %p/%t', () => {
  assert.equal(gcLogPath('java -Xlog:gc*:file=/var/log/gc.log:time,uptime -jar a.jar'), '/var/log/gc.log');
  assert.equal(gcLogPath('java -Xloggc:/opt/app/logs/gc-old.log -jar a.jar'), '/opt/app/logs/gc-old.log');
  assert.equal(gcLogPath('java -Xloggc:logs/gc.log', '/opt/app'), '/opt/app/logs/gc.log');
  assert.equal(gcLogPath('java -Xloggc:logs/gc.log'), undefined, 'relative without cwd');
  assert.equal(gcLogPath('java -Xlog:gc:file=/var/log/gc-%p.log'), undefined, 'pid pattern unresolved');
  assert.equal(gcLogPath('java -jar a.jar'), undefined);
});

test('flags output split into sections', () => {
  const f = parseFlags(`@@FLAGS
12874:
-XX:MaxHeapSize=8589934592 -XX:+UseG1GC
@@VERSION
12874:
OpenJDK 64-Bit Server VM (17.0.9+11)
@@HEAP
 garbage-first heap   total 8388608K, used 4300000K
@@UPTIME
530000.5 s
@@CMDLINE
java -jar a.jar
@@STATUS
VmRSS:\t4404224 kB
Threads:\t512`);
  assert.match(f.flags ?? '', /UseG1GC/);
  assert.ok(!/^12874:/.test(f.flags ?? ''), 'jcmd echoes the pid; dropped');
  assert.match(f.version ?? '', /17\.0\.9/);
  assert.match(f.heap ?? '', /used 4300000K/);
  assert.match(f.status ?? '', /Threads:\s*512/);
});

test('failures explained in plain words', () => {
  assert.match(explainFailure('@@ERR 没有找到 jstack / jcmd（只装了 JRE？）', 1) ?? '', /没有找到 jstack/);
  assert.match(explainFailure('12874: Unable to open socket file /proc/12874/root/tmp/.java_pid12874: target process not responding', 1) ?? '', /连不上目标 JVM/);
  assert.match(explainFailure('sudo: a password is required', 1) ?? '', /sudo 密码/);
  assert.match(explainFailure('well-known file is not secure', 1) ?? '', /权限不够/);
  assert.match(explainFailure('No such process', 1) ?? '', /已经退出/);
  assert.equal(explainFailure('Full thread dump ...', 0), undefined);
});

test('list script only reads', () => {
  assert.ok(!/\brm\b|\bkill\b|\bmv\b|>\s*\/(?!dev\/null)/.test(LIST_SCRIPT));
  assert.match(LIST_SCRIPT, /readlink \/proc/);
});
