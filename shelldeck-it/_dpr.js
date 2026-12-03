const { app, screen } = require('electron');
app.whenReady().then(() => { console.log(JSON.stringify(screen.getAllDisplays().map(d => ({ scale: d.scaleFactor, size: d.size })))); app.quit(); });
