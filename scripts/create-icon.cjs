const { readFileSync, writeFileSync, mkdirSync, mkdtempSync, copyFileSync, rmSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { tmpdir } = require('node:os');
const { spawnSync } = require('node:child_process');
const { DOMParser, XMLSerializer } = require('@xmldom/xmldom');

const root = resolve(__dirname, '..');

if (process.versions.electron) {
  const { app, BrowserWindow } = require('electron');
  const work = process.argv[2];
  app.setPath('userData', join(work, 'electron'));
  app.whenReady().then(async () => {
    app.dock?.hide();
    const view = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    await view.loadURL('data:text/html,<html><body></body></html>');
    const svg = readFileSync(join(root, 'desktop/icon.svg'), 'utf8');
    const document = new DOMParser().parseFromString(svg, 'image/svg+xml');
    const symbol = document.getElementById('symbol');
    if (!symbol) throw new Error('Missing icon symbol');
    symbol.removeAttribute('filter');
    for (const path of Array.from(symbol.getElementsByTagName('path'))) path.setAttribute('stroke', '#000000');
    const template = `<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="232 222 536 580">${new XMLSerializer().serializeToString(symbol)}</svg>`;
    async function render(source, size, path) {
      const png = await view.webContents.executeJavaScript(`(async () => {
        const image = new Image();
        image.src = ${JSON.stringify(`data:image/svg+xml;base64,${Buffer.from(source).toString('base64')}`)};
        await image.decode();
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = ${size};
        const context = canvas.getContext('2d');
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, ${size}, ${size});
        return canvas.toDataURL('image/png').split(',')[1];
      })()`);
      writeFileSync(path, Buffer.from(png, 'base64'));
    }
    const iconset = join(work, 'Aside.iconset');
    mkdirSync(iconset);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const name = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
        await render(svg, size * scale, join(iconset, name));
      }
    }
    await render(svg, 1024, join(work, 'icon.png'));
    await render(template, 18, join(work, 'trayTemplate.png'));
    await render(template, 36, join(work, 'trayTemplate@2x.png'));
    view.destroy();
    app.quit();
  }).catch(error => { console.error(error); app.exit(1); });
} else {
  const work = mkdtempSync(join(tmpdir(), 'aside-icons-'));
  try {
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const render = spawnSync(require('electron'), [__filename, work], { env, stdio: 'inherit', timeout: 60000 });
    if (render.status !== 0) throw render.error ?? new Error(`Icon rendering exited with ${render.status}`);
    const pack = spawnSync('/usr/bin/iconutil', [
      '-c', 'icns', join(work, 'Aside.iconset'), '-o', join(work, 'icon.icns')
    ], { stdio: 'inherit' });
    if (pack.status !== 0) throw pack.error ?? new Error(`iconutil exited with ${pack.status}`);
    for (const name of ['icon.png', 'icon.icns', 'trayTemplate.png', 'trayTemplate@2x.png']) {
      copyFileSync(join(work, name), join(root, 'desktop', name));
    }
    console.log('Created application and menu bar icons from desktop/icon.svg');
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}
