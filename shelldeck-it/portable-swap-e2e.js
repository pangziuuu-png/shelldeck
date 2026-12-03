// Real portable hand-off, without touching the user's installed app:
//  - a stand-in "current exe" (a copy of PING.EXE) is RUNNING, as the portable exe would be
//  - Updater.restartPortable() is called with state = downloaded (the new exe is another real exe)
//  - checks: the running exe was renamed to .old.exe while still running, the new one sits under the
//    ORIGINAL name, it was actually started (a new process from that path), and the previous backup
//    recorded in update.json was removed while an unrelated .old.exe was left alone.
// app.quit() is stubbed so this test process stays alive to check the results.
const { app } = require('electron');
const fs = require('fs'), os = require('os'), path = require('path');
const { spawn, execFileSync } = require('child_process');
app.disableHardwareAcceleration();
const D = path.join(__dirname, '..', 'shelldeck', 'dist', 'main');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const PING = 'C:\\Windows\\System32\\PING.EXE';
// Stop ONLY processes started from this test's own temp folder (by full executable path), never by
// image name: the user's real ShellDeck may be running on this machine.
const killInDir = (dirPath) => {
  const ps = `Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith('${dirPath.replace(/'/g, "''")}', 'OrdinalIgnoreCase') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`;
  try { execFileSync('powershell', ['-NoProfile', '-Command', ps], { stdio: 'ignore' }); } catch { /* none */ }
};
const running = (exePath) => {
  const out = execFileSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -eq '${exePath.replace(/'/g, "''")}' } | Measure-Object).Count`], { encoding: 'utf8' });
  return Number(out.trim());
};

let finished = false;
const step = (n) => fs.appendFileSync(path.join(__dirname, '_ps-steps.txt'), `${new Date().toISOString().slice(11, 23)} ${n}\n`);
step('script loaded');
process.on('uncaughtException', (e) => step('UNCAUGHT ' + (e && e.stack || e)));
process.on('unhandledRejection', (e) => step('UNHANDLED ' + (e && e.stack || e)));
app.whenReady().then(async () => {
  step('ready');
  const res = {};
  const fail = [];
  const check = (n, ok, d = '') => { res[n] = ok ? 'OK' : `FAIL ${d}`; if (!ok) fail.push(n); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pswap-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sd-pswap-data-'));
  const cur = path.join(dir, 'ShellDeck-0.26.0-portable.exe');
  const dl = path.join(dir, 'ShellDeck-0.27.0-portable.exe');
  const prevBackup = path.join(dir, 'ShellDeck-0.25.0-portable.old.exe'); // left by the previous upgrade
  const unrelated = path.join(dir, 'ShellDeck-0.20.0-portable.old.exe'); // not recorded: must survive
  fs.copyFileSync(PING, cur);
  fs.copyFileSync(PING, dl);
  fs.writeFileSync(path.join(dir, 'marker-new.txt'), 'x');
  fs.copyFileSync(PING, prevBackup);
  fs.copyFileSync(PING, unrelated);
  const newHash = require('crypto').createHash('sha256').update(fs.readFileSync(dl)).digest('hex');

  step('files copied');
  // The "current exe" is running.
  const curProc = spawn(cur, ['-n', '120', '127.0.0.1'], { stdio: 'ignore', detached: true });
  await wait(800);
  step('spawned');
  check('stand-in current exe is running', running(cur) === 1);
  step('checked running');

  const { Updater } = require(path.join(D, 'updater'));
  process.env.PORTABLE_EXECUTABLE_FILE = cur;
  process.env.PORTABLE_EXECUTABLE_DIR = dir;
  step('updater required');
  const u = new Updater(dataDir, () => {}, true);
  step('updater built');
  u.cfg.setPortableBackup(prevBackup);
  u.state = { phase: 'downloaded', info: { version: '0.27.0', portable: true }, file: dl };
  // restartPortable() ends with app.quit(); keep this test process alive to check the results.
  // (A before-quit preventDefault isn't enough with no window open: stub quit itself.)
  let quitCalled = false;
  const realQuit = app.quit.bind(app);
  Object.defineProperty(app, 'quit', { configurable: true, writable: true, value: () => { quitCalled = true; step('quit intercepted'); if (finished) realQuit(); } });
  app.on('will-quit', (e) => { if (!finished) { step('will-quit blocked'); e.preventDefault(); } });

  step('before restartPortable');
  const r = u.restartPortable();
  step('after restartPortable ' + JSON.stringify(r));
  // Windows keeps reporting a process under the path it was STARTED from, even after the file is
  // renamed, so check the original process by PID: still alive although its exe was renamed away.
  const oldStillRunning = (() => { try { process.kill(curProc.pid, 0); return true; } catch { return false; } })();
  await wait(1500);
  step('waited');
  check('restartPortable ok', r.ok === true, JSON.stringify(r));
  const backup = path.join(dir, 'ShellDeck-0.26.0-portable.old.exe');
  check('running exe renamed to .old.exe while it was still running', fs.existsSync(backup) && oldStillRunning, `exists=${fs.existsSync(backup)} running=${oldStillRunning}`);
  const nowHash = require('crypto').createHash('sha256').update(fs.readFileSync(cur)).digest('hex');
  check('new version sits under the ORIGINAL name', nowHash === newHash);
  check('no stray copy under the download name', !fs.existsSync(dl));
  check('the new exe was started from the original path', running(cur) >= 1, `count=${running(cur)}`);
  check('previous recorded backup removed', !fs.existsSync(prevBackup));
  check('unrelated .old.exe left alone', fs.existsSync(unrelated));
  check('new backup recorded for next time', u.cfg.portableBackup() === backup, u.cfg.portableBackup());
  check('old process asked to quit', quitCalled);
  step('part1 ' + JSON.stringify(res));

  // The read-only-folder case can't be simulated here: admin rights bypass a deny ACL on this
  // machine. Both rollback paths (rename refused at step 1, and at step 2 with undo) are covered by
  // src/main/tests/portableswap.test.ts with an injected file system.
  killInDir(dir);
  try { curProc.kill(); } catch { /* */ }
  await wait(800);

  finished = true;
  killInDir(dir);
  await wait(800);
  for (const d of [dir, dataDir]) { try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* still locked */ } }
  // Written to a file: the stand-in console exe can clobber this process's console output.
  fs.writeFileSync(path.join(__dirname, '_ps-result.json'), JSON.stringify({ res, fail }, null, 1));
  console.log(fail.length ? `FAILED: ${fail.join(', ')}` : 'ALL PASSED');
  app.exit(0);
});
