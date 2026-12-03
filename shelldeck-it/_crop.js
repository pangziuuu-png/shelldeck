const { app, nativeImage } = require('electron');
app.whenReady().then(() => {
  const img = nativeImage.createFromPath(process.argv[2]);
  const s = img.getSize(); console.log('size', JSON.stringify(s));
  const L = img.crop({ x: 0, y: 0, width: 60, height: 120 }).resize({ width: 360, quality: 'good' });
  const R = img.crop({ x: s.width - 70, y: 0, width: 70, height: 120 }).resize({ width: 420, quality: 'good' });
  require('fs').writeFileSync('shots53/cropL.png', L.toPNG()); require('fs').writeFileSync('shots53/cropR.png', R.toPNG());
  app.quit();
});
