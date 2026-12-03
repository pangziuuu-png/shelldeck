// v0.18 host monitor over a real SSH session: exec channel, rates across samples, terminal unaffected,
// read-only connections allowed, closed session handled.
const fs = require('fs'), os = require('os'), path = require('path');
const APP = path.join(__dirname, '..', 'shelldeck', 'dist');
const { Store } = require(path.join(APP, 'main', 'store'));
const { Api } = require(path.join(APP, 'main', 'api'));
const ports = JSON.parse(fs.readFileSync(path.join(__dirname, 'ports.json'), 'utf8'));
let pass = 0, fail = 0;
const ok = (n, c, x = '') => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + ' ' + x); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const store = new Store(fs.mkdtempSync(path.join(os.tmpdir(), 'it16-')));
  store.unlock('pw-123456');
  const out = [];
  const api = new Api(store, (ch, ...args) => { if (ch === 'shell:data') out.push(String(args[args.length - 1])); });
  api.saveProject({ name: 'p' });
  const prod = store.data.envs.find((e) => e.kind === 'prod');
  // Production + read-only: monitoring must still work (it is read-only).
  const c = api.saveConnection({ id: '', envId: prod.id, name: 'app-01', type: 'ssh', host: '127.0.0.1', port: ports.ssh, username: 'test', authMethod: 'password', jumpChain: [], readOnly: true, confirmDanger: true, owner: 'personal', createdAt: 0 }, 'test');
  const { sid } = await api.openSession(c.id, 120, 32);
  await wait(300);

  const a = await api.monitorSample(sid);
  ok('first sample ok', a.ok === true, JSON.stringify(a).slice(0, 200));
  ok('host parsed', a.host && a.host.name === 'app-01' && a.host.cores === 8, JSON.stringify(a.host));
  ok('first sample has no rates yet', a.cpuPct === undefined && a.net[0].rxBps === undefined);
  ok('memory from MemAvailable', Math.round(a.mem.usedPct) === 86, a.mem.usedPct);
  ok('findings include memory and disk', a.findings.some((f) => /内存/.test(f.text)) && a.findings.some((f) => /\/var\/log/.test(f.text)), JSON.stringify(a.findings));

  // Type into the terminal while sampling: both work over the same SSH client.
  const before = out.join('').length;
  api.shellWrite(sid, 'pwd\r');
  await wait(1100);
  const b = await api.monitorSample(sid);
  ok('second sample has CPU %', typeof b.cpuPct === 'number' && b.cpuPct > 0 && b.cpuPct <= 100, b.cpuPct);
  ok('second sample has network rates', b.net[0].iface === 'eth0' && b.net[0].rxBps > 0 && b.net[0].txBps > 0, JSON.stringify(b.net[0]));
  await wait(200);
  // The pwd answer arrives on the interactive channel, after the command was typed.
  ok('terminal unaffected by monitoring', out.join('').slice(before).includes('/home/test'), JSON.stringify(out.join('').slice(before, before + 160)));
  ok('java process shows its app', b.procsCpu[0].name === 'java (nacos)', b.procsCpu[0].name);

  // A dozen quick samples in parallel with typing: no errors, no channel leak.
  const many = await Promise.all(Array.from({ length: 12 }, () => api.monitorSample(sid)));
  ok('12 concurrent samples all ok', many.every((x) => x.ok), many.filter((x) => !x.ok).map((x) => x.reason).join());

  // Reset clears rate history.
  api.monitorReset(sid);
  const r = await api.monitorSample(sid);
  ok('reset clears rates', r.cpuPct === undefined);

  // Thresholds are configurable and validated.
  api.monitorSetThresholds({ memPct: 95 });
  const t = await api.monitorSample(sid);
  ok('raised memory threshold removes the memory finding', !t.findings.some((f) => /内存/.test(f.text)), JSON.stringify(t.findings));
  let threw = '';
  try { api.monitorSetThresholds({ memPct: -1 }); } catch (e) { threw = e.message; }
  ok('bad threshold rejected', /阈值/.test(threw));

  // Closed session: clear error, not a crash.
  api.closeSession(sid);
  let err = '';
  try { await api.monitorSample(sid); } catch (e) { err = e.message; }
  ok('closed session gives a clear error', /SSH/.test(err), err);

  api.closeAll();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
