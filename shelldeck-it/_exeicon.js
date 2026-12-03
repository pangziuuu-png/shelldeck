// Ask Windows for the icon of each built exe (what Explorer / the desktop shows) and save them.
const { app } = require('electron');
const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const files = [
    'D:/Project/ShellDeck/shelldeck/release/win-unpacked/ShellDeck.exe',
    'C:/Users/Administrator/Desktop/shelldeck/ShellDeck Setup 0.31.0.exe',
    'C:/Users/Administrator/Desktop/shelldeck/ShellDeck-0.31.0-portable.exe',
  ];
  const out = path.join(__dirname, 'shots53');
  for (const [i, f] of files.entries()) {
    const img = await app.getFileIcon(f, { size: 'large' });
    fs.writeFileSync(path.join(out, `exe-icon-${i}.png`), img.toPNG());
    console.log('icon', i, path.basename(f), JSON.stringify(img.getSize()));
  }
  app.quit();
});
