// Renders tools/icon.svg into the app icons. Run: NODE_PATH=/opt/node-tools/node_modules:/tmp/pwtools/node_modules node tools/render-icons.js
const { chromium } = require('playwright'); const fs = require('fs'), path = require('path');
(async () => {
  const sc = require('@sparticuz/chromium').default;
  const b = await chromium.launch({ executablePath: await sc.executablePath(), args: sc.args.filter(a => !/single-process|headless/.test(a)) });
  const svg = fs.readFileSync(path.join(__dirname, 'icon.svg'), 'utf8');
  for (const [n, f] of [[512, 'icon-512.png'], [192, 'icon-192.png'], [180, 'apple-touch-icon.png']]) {
    const p = await b.newPage({ viewport: { width: n, height: n } });
    await p.setContent(`<html><body style="margin:0">${svg.replace('width="512" height="512"', `width="${n}" height="${n}"`)}</body></html>`);
    await p.screenshot({ path: path.join(__dirname, '..', 'icons', f) }); await p.close();
  }
  await b.close();
})();
