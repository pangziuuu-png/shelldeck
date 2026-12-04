import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  detectKind, parseThreadDumps, analyzeThreads, findDeadlocks, groupThreads, namePattern, stuckAcross,
  parseHsErr, crashSignature, parseHisto, analyzeHisto, prettyClass, parseGc, analyzeGc, parseException, foldFrames, toMarkdown, isFramework,
} from '../javadiag';

// Real files from JDK 21 (tests/fixtures/java): a deadlock + 6 threads parked on one ReentrantLock,
// a jmap -histo, an hs_err from Unsafe.putAddress(8), and a GC log that ran out of heap.
const FIX = path.resolve(__dirname, '../../../src/main/tests/fixtures/java');
const read = (f: string) => fs.readFileSync(path.join(FIX, f), 'utf8');

test('detectKind recognises each file type', () => {
  assert.equal(detectKind(read('td21.txt')), 'threads');
  assert.equal(detectKind(read('hs_err_unsafe.log')), 'hserr');
  assert.equal(detectKind(read('histo.txt')), 'histo');
  assert.equal(detectKind(read('gcleak.log')), 'gc');
  assert.equal(detectKind('java.lang.IllegalStateException: boom\n\tat com.a.B.c(B.java:1)\n'), 'exception');
  assert.equal(detectKind('hello'), 'unknown');
});

test('thread dump (JDK 21): threads, states, locks, JVM deadlock section', () => {
  const [d] = parseThreadDumps(read('td21.txt'));
  assert.match(d.jvm ?? '', /HotSpot.*21\.0/);
  assert.equal(d.at, '2026-12-04 09:50:25');
  const a = d.threads.find((t) => t.name === 'worker-a')!;
  assert.equal(a.state, 'BLOCKED');
  assert.ok(a.locks.some((l) => l.kind === 'waiting' && /Object/.test(l.cls)));
  assert.ok(a.locks.some((l) => l.kind === 'locked'));
  const main = d.threads.find((t) => t.name === 'main')!;
  assert.equal(main.state, 'TIMED_WAITING');
  assert.ok(main.owns.some((o) => /ReentrantLock/.test(o)), 'main holds the ReentrantLock');
  assert.ok(main.cpuMs !== undefined);
  // Thread headers inside the deadlock section must not become extra threads.
  assert.equal(d.threads.filter((t) => t.name === 'worker-a').length, 1);
  assert.equal(d.jvmDeadlocks.length, 1);
  assert.deepEqual(d.jvmDeadlocks[0].threads.map((t) => t.name).sort(), ['worker-a', 'worker-b']);
  assert.equal(d.jvmDeadlocks[0].threads.find((t) => t.name === 'worker-a')!.heldBy, 'worker-b');
});

test('deadlock found by walking monitors when the JVM section is missing (dump cut off)', () => {
  const t = read('td21.txt');
  const cut = t.slice(0, t.indexOf('Found one Java-level deadlock'));
  const [d] = parseThreadDumps(cut);
  assert.equal(d.jvmDeadlocks.length, 0);
  const dl = findDeadlocks(d);
  assert.equal(dl.length, 1);
  assert.deepEqual(dl[0].threads.map((x) => x.name).sort(), ['worker-a', 'worker-b']);
});

test('grouping: 6 pool threads parked on the same lock become one group', () => {
  const [d] = parseThreadDumps(read('td21.txt'));
  const g = groupThreads(d);
  const pool = g.find((x) => x.name === 'pool-*')!;
  assert.equal(pool.count, 6);
  assert.equal(pool.state, 'WAITING');
  assert.match(pool.waitsOn ?? '', /ReentrantLock/);
  assert.match(pool.top, /Dl\.lambda\$main\$2/);
  // VM-internal threads (no Java stack) are not grouped.
  assert.ok(!g.some((x) => /GC Thread|VM Thread/.test(x.name)));
  assert.equal(namePattern('http-nio-8080-exec-12'), 'http-nio-8080-exec-*');
  assert.equal(namePattern('pool-3-thread-7'), 'pool-3-thread-*');
});

test('analysis puts the deadlock first and flags the pile on one lock', () => {
  const r = analyzeThreads(parseThreadDumps(read('td21.txt')));
  assert.equal(r.findings[0].level, 'bad');
  assert.match(r.findings[0].title, /死锁：2 个线程/);
  assert.ok(r.findings.some((f) => /6 个线程卡在同一处：抢同一把锁/.test(f.title)), JSON.stringify(r.findings));
  assert.equal(r.byState.BLOCKED, 2);
  assert.ok(r.total > 10);
});

test('several dumps: stuck threads detected across all of them', () => {
  const one = read('td21.txt');
  const dumps = parseThreadDumps(one + '\n' + one + '\n' + one);
  assert.equal(dumps.length, 3);
  const stuck = stuckAcross(dumps);
  assert.ok(stuck.has('pool-1') && stuck.has('worker-a'));
  const r = analyzeThreads(dumps);
  assert.equal(r.dumps, 3);
  assert.ok(r.findings.some((f) => /3 份 dump 里一个都没动/.test(f.detail)), JSON.stringify(r.findings));
  // A thread whose stack changes between dumps is not stuck.
  const moved = one.split('at Dl.lambda$main$2(Dl.java:10)').join('at Dl.other(Dl.java:99)');
  assert.ok(!stuckAcross(parseThreadDumps(one + '\n' + moved)).has('pool-1'));
});

test('JDK 8 style dump (hex nid, no cpu=) parses', () => {
  const d8 = `2026-12-04 10:00:00
Full thread dump Java HotSpot(TM) 64-Bit Server VM (25.352-b08 mixed mode):

"http-nio-8080-exec-1" #20 daemon prio=5 os_prio=0 tid=0x00007f2a8c001000 nid=0x3f2b waiting on condition [0x00007f2a]
   java.lang.Thread.State: WAITING (parking)
	at sun.misc.Unsafe.park(Native Method)
	- parking to wait for  <0x00000000c1a2b3c4> (a java.util.concurrent.SynchronousQueue$TransferStack)
	at java.util.concurrent.locks.LockSupport.park(LockSupport.java:175)
	at com.zaxxer.hikari.util.ConcurrentBag.borrow(ConcurrentBag.java:151)
	at com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:180)
	at com.allcam.order.OrderDao.find(OrderDao.java:33)

"VM Thread" os_prio=0 tid=0x00007f2a8c0a1000 nid=0x3f01 runnable
`;
  const [d] = parseThreadDumps(d8);
  const t = d.threads.find((x) => x.name === 'http-nio-8080-exec-1')!;
  assert.equal(t.nid, '0x3f2b');
  assert.equal(t.daemon, true);
  assert.equal(t.cpuMs, undefined);
  assert.ok(d.threads.find((x) => x.name === 'VM Thread')!.vm);
  // 5 of these = a pool exhaustion finding.
  const many = d8.replace(/"http-nio-8080-exec-1"[\s\S]*?OrderDao.java:33\)\n/, (blk) => [1, 2, 3, 4, 5].map((i) => blk.replace('exec-1"', `exec-${i}"`)).join('\n'));
  const r = analyzeThreads(parseThreadDumps(many));
  assert.ok(r.findings.some((f) => /数据库连接池取不到连接/.test(f.title)), JSON.stringify(r.findings));
});

test('hs_err (real, Unsafe write to address 8): kind, frames, facts', () => {
  const h = parseHsErr(read('hs_err_unsafe.log'));
  assert.equal(h.kind, 'jvm');
  assert.match(h.title, /Unsafe/);
  assert.match(h.signal ?? '', /EXCEPTION_ACCESS_VIOLATION/);
  assert.equal(h.library, 'jvm.dll');
  assert.equal(h.thread, 'main');
  assert.equal(h.address, '0x0000000000000008');
  assert.match(h.detail, /空指针/);
  assert.match(h.detail, /Crash\.main/);
  assert.ok(h.javaFrames.some((f) => /Crash\.main/.test(f)));
  assert.match(h.jre ?? '', /21\.0\.8/);
  assert.equal(h.gc, 'G1 GC');
  assert.match(h.commandLine ?? '', /Crash/);
  assert.match(h.time ?? '', /2026/);
});

test('hs_err: native library crash (Linux SIGSEGV in a .so)', () => {
  const t = `#
# A fatal error has been detected by the Java Runtime Environment:
#
#  SIGSEGV (0xb) at pc=0x00007f3a2c1a21c8, pid=12874, tid=412
#
# JRE version: OpenJDK Runtime Environment (17.0.9+11) (build 17.0.9+11)
# Java VM: OpenJDK 64-Bit Server VM (17.0.9+11, mixed mode, sharing, tiered, compressed oops, compressed class ptrs, g1 gc, linux-amd64)
# Problematic frame:
# C  [libopencv_core.so.4.5+0x3a21c8]  cv::Mat::create(int, int const*, int)+0x58
#

---------------  T H R E A D  ---------------

Current thread (0x00007f3a90012000):  JavaThread "media-worker-3" [_thread_in_native, id=412, stack(0x00007f3a,0x00007f3b)]

Java frames: (J=compiled Java code, j=interpreted, Vv=VM code)
j  com.allcam.media.ImageDecoder.decodeNative([BII)[B+0
J 1234 c2 com.allcam.media.ImageDecoder.decode(Ljava/lang/String;)V (67 bytes)

siginfo: si_signo: 11 (SIGSEGV), si_code: 1 (SEGV_MAPERR), si_addr: 0x0000000000000008
`;
  const h = parseHsErr(t);
  assert.equal(h.kind, 'native');
  assert.equal(h.library, 'libopencv_core.so.4.5');
  assert.match(h.title, /本地库崩溃/);
  assert.match(h.detail, /com\.allcam\.media\.ImageDecoder\.decodeNative/);
  assert.equal(h.thread, 'media-worker-3');
  assert.equal(h.threadState, '_thread_in_native');
  // Same frame with another offset = same crash.
  assert.equal(crashSignature(h), crashSignature(parseHsErr(t.replace('+0x58', '+0x60').replace('0x00007f3a2c1a21c8', '0x1'))));
});

test('hs_err: native memory OOM', () => {
  const h = parseHsErr(`#
# There is insufficient memory for the Java Runtime Environment to continue.
# Native memory allocation (mmap) failed to map 65536 bytes for committing reserved memory.
`);
  assert.equal(h.kind, 'oom');
  assert.match(h.title, /系统内存不够/);
});

test('jmap -histo: descriptors, totals, user-class finding', () => {
  const h = parseHisto(read('histo.txt'));
  assert.equal(h.rows[0].cls, 'byte[]');
  assert.equal(h.rows[0].instances, 4747);
  assert.equal(h.totalBytes, 2902760);
  assert.equal(prettyClass('[Ljava.lang.Object;'), 'java.lang.Object[]');
  assert.equal(prettyClass('[[I'), 'int[][]');
  const r = analyzeHisto(h);
  assert.equal(r.top.length, 15);
  assert.ok(r.findings.some((f) => /byte\[\] 占了/.test(f.title)), JSON.stringify(r.findings));
  const leak = analyzeHisto(parseHisto(' num #instances #bytes class name\n----\n   1:   4120000  1975000000  com.allcam.order.OrderContext\n   2: 10 1000 [B\nTotal 4120010 1975001000\n'));
  assert.equal(leak.findings[0].level, 'bad');
  assert.match(leak.findings[0].title, /OrderContext 占了 100%/);
});

test('GC log (real unified log that ran out of heap): leak and pause findings', () => {
  const ev = parseGc(read('gcleak.log'));
  assert.ok(ev.length > 20);
  assert.ok(ev.filter((e) => e.full).length >= 20);
  assert.equal(ev[0].kind.startsWith('Pause Full'), true);
  assert.equal(ev[ev.length - 1].capMb, 64);
  const r = analyzeGc(ev);
  assert.equal(r.findings[0].level, 'bad');
  assert.match(r.findings[0].title, /full GC 之后堆仍占 9\d%/);
  // The normal app log (no full GC) is reported as fine.
  const ok = analyzeGc(parseGc(read('gc.log')));
  assert.equal(ok.findings[0].level, 'ok');
});

test('GC log JDK 8 format', () => {
  const ev = parseGc(`2026-12-04T09:50:25.123+0800: 12.345: [GC (Allocation Failure) [PSYoungGen: 65536K->1024K(76288K)] 65536K->2048K(251392K), 0.0123456 secs] [Times: user=0.02 sys=0.00, real=0.01 secs]
2026-12-04T09:50:35.123+0800: 22.345: [Full GC (Ergonomics) [PSYoungGen: 1024K->0K(76288K)] [ParOldGen: 160000K->150000K(175104K)] 161024K->150000K(251392K), [Metaspace: 3000K->3000K(1056768K)], 1.2345 secs] [Times: user=2 sys=0, real=1.23 secs]`);
  assert.equal(ev.length, 2);
  assert.equal(ev[1].full, true);
  assert.equal(Math.round(ev[1].pauseMs), 1235);
  assert.equal(ev[0].wall, '2026-12-04T09:50:25.123+0800');
  assert.ok(analyzeGc(ev).findings.some((f) => /最长一次停顿/.test(f.title)));
});

test('exception: Caused by chain, root cause, first user frame, hint', () => {
  const r = parseException(`org.springframework.jdbc.CannotGetJdbcConnectionException: Failed to obtain JDBC Connection
	at org.springframework.jdbc.datasource.DataSourceUtils.getConnection(DataSourceUtils.java:84)
	at com.allcam.order.OrderDao.find(OrderDao.java:33)
	at com.allcam.order.OrderService.get(OrderService.java:21)
Caused by: java.sql.SQLTransientConnectionException: HikariPool-1 - Connection is not available, request timed out after 30000ms.
	at com.zaxxer.hikari.pool.HikariPool.createTimeoutException(HikariPool.java:696)
	at com.zaxxer.hikari.pool.HikariPool.getConnection(HikariPool.java:197)
	... 12 more
`)!;
  assert.equal(r.chain.length, 2);
  assert.equal(r.root.cls, 'java.sql.SQLTransientConnectionException');
  assert.equal(r.root.more, 12);
  assert.match(r.title, /根因：SQLTransientConnectionException/);
  assert.match(r.firstUserFrame ?? '', /OrderDao\.find/);
  assert.match(r.detail, /连接池取不到连接/);
  assert.equal(parseException('no stack here'), null);
});

test('frames: framework detection and folding', () => {
  assert.ok(isFramework('at org.springframework.web.servlet.DispatcherServlet.doDispatch(DispatcherServlet.java:1)'));
  assert.ok(isFramework('java.base@21.0.8/java.lang.Thread.run(Thread.java:1583)'));
  assert.ok(!isFramework('com.allcam.order.OrderService.create(OrderService.java:88)'));
  const f = foldFrames(['com.a.X.a(X.java:1)', 'org.springframework.a.B.b(B.java:1)', 'org.springframework.a.B.c(B.java:1)', 'org.apache.catalina.D.d(D.java:1)', 'org.apache.catalina.D.e(D.java:1)', 'com.a.Y.y(Y.java:1)', 'java.lang.Thread.run(Thread.java:1)'], 1);
  assert.ok(f.some((x) => 'fold' in x && x.fold.length === 4));
  assert.ok(f.some((x) => 'frame' in x && x.mine && /Y\.y/.test(x.frame)));
});

test('markdown report', () => {
  const md = toMarkdown({ title: 'T', facts: [['a', 'b|c']], findings: [{ level: 'bad', title: 'x', detail: 'y' }], code: 'z' });
  assert.match(md, /^# T/);
  assert.match(md, /🔴 \*\*x\*\*/);
  assert.match(md, /b\\\|c/);
  assert.match(md, /```\nz\n```/);
});
