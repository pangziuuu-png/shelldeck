// Copies this version's installer and portable exe to the user's chosen folder after `npm run dist`.
// Only the two .exe files are copied; existing files with other versions are left alone.
const fs = require('fs');
const path = require('path');

const DEST = process.env.SHELLDECK_RELEASE_DIR || 'C:\\Users\\Administrator\\Desktop\\shelldeck';
const root = path.join(__dirname, '..');
const { version } = require(path.join(root, 'package.json'));
const names = [`ShellDeck Setup ${version}.exe`, `ShellDeck-${version}-portable.exe`];

fs.mkdirSync(DEST, { recursive: true });
for (const n of names) {
  const src = path.join(root, 'release', n);
  if (!fs.existsSync(src)) {
    console.error(`missing ${src}`);
    process.exitCode = 1;
    continue;
  }
  try {
    fs.copyFileSync(src, path.join(DEST, n));
    console.log(`copied ${n} -> ${DEST}`);
  } catch (e) {
    // A running copy of the same version locks its exe (EBUSY); report and keep going with the other file.
    console.error(`could not copy ${n}: ${e.code === 'EBUSY' || e.code === 'EPERM' ? 'file is in use (close that ShellDeck and rerun this script)' : e.message}`);
    process.exitCode = 1;
  }
}
