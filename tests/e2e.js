// Play-through test of Rummage in real Chromium at iPhone size (390 x 844, touch, 2x).
// Run: NODE_PATH=/opt/node-tools/node_modules:/tmp/pwtools/node_modules node tests/e2e.js
// Needs test photos in /tmp/rtest (photo1.jpg, photo2.jpg, notimage.jpg).
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const ROOT = path.join(__dirname, '..');
const OUT = process.env.OUT || '/tmp/rummage-test'; fs.mkdirSync(OUT, { recursive: true });
const PH = process.env.PHOTOS || '/tmp/rtest';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((q, r) => {
  let p = decodeURIComponent(q.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  fs.readFile(f, (e, d) => { if (e) { r.writeHead(404); r.end(); return; } r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' }); r.end(d); });
});
let fails = 0, passes = 0;
const check = (c, msg) => { if (c) { passes++; console.log('ok  ', msg); } else { fails++; console.log('FAIL', msg); } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

(async () => {
  await new Promise(r => server.listen(8766, r));
  let exe = chromium.executablePath(), extra = [];
  if (!fs.existsSync(exe)) { const sc = require('@sparticuz/chromium').default; exe = await sc.executablePath(); extra = sc.args.filter(a => !/single-process|headless/.test(a)); }
  const browser = await chromium.launch({ executablePath: exe, args: extra });
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, hasTouch: true, isMobile: true, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  const shot = n => page.screenshot({ path: `${OUT}/${n}.png` });
  const noOverflow = async label => check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `no sideways scroll: ${label}`);

  const t0 = Date.now();
  await page.goto('http://localhost:8766/');
  await page.waitForSelector('#empty:not([hidden])', { timeout: 3000 });
  check(Date.now() - t0 < 1500, `opens straight to work, no intro (${Date.now() - t0} ms to the first screen)`);
  check(await page.evaluate(() => /user-scalable=no/.test(document.querySelector('meta[name=viewport]').content) && getComputedStyle(document.body).touchAction === 'manipulation'), 'double-tap zoom off (viewport + touch-action)');
  check(await page.isVisible('#empty') && !(await page.isVisible('#newBtn')), 'first run shows the how-to, not an empty list');
  await shot('01-empty'); await noOverflow('empty');

  // ---- new bin with photo + items
  await page.tap('#emptyNew');
  await page.waitForSelector('#edit:not([hidden])');
  check(await page.textContent('#editTitle') === 'New bin', 'new bin form opens');
  await page.tap('#editSave');
  check(await page.isVisible('#labelErr'), 'saving with no label asks for one');
  await page.fill('#fLabel', 'Bin C'); await page.fill('#fWhere', 'Shelf 2');
  await page.setInputFiles('#fLibrary', path.join(PH, 'photo1.jpg'));
  await page.waitForFunction(() => document.querySelectorAll('#fPhotos .pcell img[src^=blob]').length === 1, null, { timeout: 8000 });
  check(true, 'photo from library saved and shown');
  const stored = await page.evaluate(async () => { const d = await new Promise(r => { const q = indexedDB.open('rummage'); q.onsuccess = () => r(q.result); }); const all = await new Promise(r => { const q = d.transaction('photos').objectStore('photos').getAll(); q.onsuccess = () => r(q.result); }); return all.map(p => ({ w: p.w, h: p.h, size: p.blob.size, t: p.thumb.size })); });
  check(stored.length === 1 && Math.max(stored[0].w, stored[0].h) === 1600 && stored[0].size < 600000, `photo shrunk for storage (${stored[0]?.w}x${stored[0]?.h}, ${Math.round(stored[0]?.size / 1024)} KB)`);
  for (const it of ['#8 wood screws', 'Drywall screws']) { await page.fill('#fItem', it); await page.press('#fItem', 'Enter'); }
  // paste a list split by line
  await page.focus('#fItem');
  await page.evaluate(() => { const dt = new DataTransfer(); dt.setData('text/plain', 'Wall anchors\n- Finish nails\n\nWood glue'); document.querySelector('#fItem').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); });
  check(await page.$$eval('#fItems input', a => a.length) === 5, 'pasted list split into separate items');
  check((await page.$$eval('#fItems input', a => a.map(x => x.value))).includes('Finish nails'), 'list bullets stripped');
  await page.setInputFiles('#fLibrary', path.join(PH, 'notimage.jpg'));
  await sleep(500);
  check(await page.$$eval('#fPhotos .pcell', a => a.length) === 1 && await page.isVisible('#toast'), 'a broken photo file is refused with a message');
  await shot('02-edit'); await noOverflow('edit');
  await page.tap('#editSave');
  await page.waitForSelector('#bin:not([hidden])');
  check(await page.textContent('#binLabel') === 'Bin C', 'bin view shows the label');
  check(await page.$$eval('#binItems button', a => a.length) === 5, 'bin view lists 5 things');
  await page.waitForFunction(() => document.querySelector('#binPhotos img')?.src.startsWith('blob'));
  await shot('03-bin'); await noOverflow('bin');

  // quick add on the bin view
  await page.fill('#quickInput', 'Picture hangers'); await page.press('#quickInput', 'Enter');
  await page.waitForFunction(() => document.querySelectorAll('#binItems button').length === 6, null, { timeout: 3000 }).catch(() => {});
  check(await page.$$eval('#binItems button', a => a.length) === 6, 'quick add from the bin view');

  // photo viewer
  await page.tap('#binPhotos [data-view="0"]');
  await page.waitForFunction(() => document.querySelector('#viewerImg').src.startsWith('blob'));
  check(await page.isVisible('#viewer'), 'photo opens full screen');
  await page.tap('#viewerScroll'); check(await page.$eval('#viewerScroll', e => e.classList.contains('zoom')), 'tap zooms the photo');
  await page.tap('#viewerClose'); check(!(await page.isVisible('#viewer')), 'viewer closes');

  // ---- second bin, by camera button
  await page.tap('[data-back]'); await page.waitForSelector('#home:not([hidden])');
  await page.tap('#newBtn'); await page.waitForSelector('#edit:not([hidden])');
  check(await page.inputValue('#fWhere') === 'Shelf 2', 'next new bin starts on the same shelf');
  await page.fill('#fLabel', 'Bin D'); await page.fill('#fWhere', 'Workbench');
  await page.setInputFiles('#fCamera', path.join(PH, 'photo2.jpg'));
  await page.waitForFunction(() => document.querySelectorAll('#fPhotos .pcell img[src^=blob]').length === 1, null, { timeout: 8000 });
  for (const it of ['Soldering iron', 'Solder', 'Heat shrink tubing', 'Extension cord, 25 ft']) { await page.fill('#fItem', it); await page.tap('#fItemAdd'); }
  await page.tap('#editSave'); await page.waitForSelector('#bin:not([hidden])');
  await page.tap('[data-back]'); await page.waitForSelector('#home:not([hidden])');
  check(await page.$$eval('.drawer', a => a.length) === 2, 'home shows 2 bins');
  check((await page.$$eval('.group-h', a => a.map(x => x.textContent))).join('|') === 'Shelf 2|Workbench', 'bins grouped by where they live');
  await page.waitForFunction(() => [...document.querySelectorAll('.drawer img')].every(i => i.src.startsWith('blob')));
  await shot('04-home'); await noOverflow('home');

  // ---- search
  const search = async q => { await page.fill('#q', q); await sleep(150); return page.$$eval('.hit', a => a.map(h => h.querySelector('.tape').textContent)); };
  check(JSON.stringify(await search('screw')) === '["Bin C"]', 'search "screw" -> Bin C');
  check(await page.$$eval('.hit mark', a => a.length) >= 2, 'matching words highlighted');
  await shot('05-search-screw');
  check(JSON.stringify(await search('screws')) === '["Bin C"]', 'plural "screws" -> Bin C');
  check(JSON.stringify(await search('soldering iron')) === '["Bin D"]', 'search "soldering iron" -> Bin D');
  const firstSolder = await search('solder'); check(firstSolder[0] === 'Bin D', 'search "solder" -> Bin D');
  check(JSON.stringify(await search('soldring')) === '["Bin D"]', 'typo "soldring" still finds Bin D');
  check(JSON.stringify(await search('Cord')) === '["Bin D"]', 'capitals ignored, "Cord" finds the extension cord');
  check(JSON.stringify(await search('shelf 2')) === '["Bin C"]', 'search by shelf name');
  check(JSON.stringify(await search('#8')) === '["Bin C"]', 'search "#8"');
  check((await search('zebra')).length === 0 && await page.isVisible('.nothing'), 'no match says so');
  await shot('06-search-none');
  await search('heat shrink');
  await page.tap('.hit'); await page.waitForSelector('#bin:not([hidden])');
  check(await page.textContent('#binLabel') === 'Bin D', 'tapping a result opens that bin');
  await page.tap('[data-back]'); await page.waitForSelector('#home:not([hidden])');
  check(await page.inputValue('#q') === 'heat shrink' && await page.$$eval('.hit', a => a.length) === 1, 'back keeps the search');
  await page.tap('#qClear'); check(await page.inputValue('#q') === '', 'clear button empties search');

  // ---- move an item from Bin D to Bin C
  await page.tap('.drawer:has-text("Bin D")'); await page.waitForSelector('#bin:not([hidden])');
  await page.tap('#binItems button:has-text("Solder")'); // "Soldering iron" first? pick exact below
  await page.waitForSelector('#sheetWrap:not([hidden])');
  const menuTitle = await page.textContent('#sheet h3');
  await page.tap('#sheet [data-v="move"]'); await sleep(100);
  await page.tap('#sheet .pick:has-text("Bin C")'); await sleep(200);
  check(!(await page.$$eval('#binItems button', a => a.map(x => x.textContent))).includes(menuTitle), `moved "${menuTitle}" out of Bin D`);
  await page.tap('[data-back]'); await page.waitForSelector('#home:not([hidden])');
  check((await search(menuTitle)).includes('Bin C'), `search now finds "${menuTitle}" in Bin C`);
  await page.fill('#q', '');
  // rename + delete item
  await page.tap('.drawer:has-text("Bin C")'); await page.waitForSelector('#bin:not([hidden])');
  await page.tap('#binItems button:has-text("Wood glue")'); await page.tap('#sheet [data-v="rename"]');
  await page.fill('#renameIn', 'Titebond wood glue'); await page.tap('#sheet [data-v="ok"]'); await sleep(150);
  check((await page.$$eval('#binItems button', a => a.map(x => x.textContent))).includes('Titebond wood glue'), 'rename an item');
  await page.tap('#binItems button:has-text("Picture hangers")'); await page.tap('#sheet [data-v="del"]'); await sleep(150);
  check(!(await page.$$eval('#binItems button', a => a.map(x => x.textContent))).includes('Picture hangers'), 'take an item off');

  // ---- edit: change label, remove photo, cancel keeps original
  await page.tap('#editBtn'); await page.waitForSelector('#edit:not([hidden])');
  await page.fill('#fLabel', 'Changed'); await page.tap('#fPhotos [data-rmphoto]');
  await page.tap('#editCancel'); await page.waitForSelector('#bin:not([hidden])');
  check(await page.textContent('#binLabel') === 'Bin C' && await page.$$eval('#binPhotos img', a => a.length) === 1, 'cancel edit leaves bin as it was');
  await page.tap('#editBtn'); await page.fill('#fNotes', 'Top of the cabinet, left side.'); await page.tap('#editSave');
  await page.waitForSelector('#bin:not([hidden])');
  check(await page.textContent('#binNotes') === 'Top of the cabinet, left side.', 'notes saved and shown');
  await page.tap('[data-back]');

  // ---- reload: data persists
  await page.reload(); await page.waitForSelector('.drawer');
  check(await page.$$eval('.drawer', a => a.length) === 2, 'bins still there after closing and reopening');
  check((await search('notes cabinet'))[0] === 'Bin C' || (await search('cabinet'))[0] === 'Bin C', 'notes are searchable');
  await page.fill('#q', '');

  // ---- offline
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null || navigator.serviceWorker.ready, null, { timeout: 5000 });
  await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await sleep(500);
  await ctx.setOffline(true);
  await page.reload(); await page.waitForSelector('.drawer', { timeout: 6000 }).catch(() => {});
  check(await page.$$eval('.drawer', a => a.length) === 2, 'opens and shows bins with no signal');
  check((await search('screw'))[0] === 'Bin C', 'search works offline');
  await page.fill('#q', '');
  await ctx.setOffline(false);

  // ---- backup export
  const dlP = page.waitForEvent('download', { timeout: 8000 });
  await page.tap('#settingsBtn'); await page.tap('#sheet [data-v="export"]');
  const dl = await dlP; const bp = path.join(OUT, dl.suggestedFilename()); await dl.saveAs(bp);
  const backup = JSON.parse(fs.readFileSync(bp, 'utf8'));
  check(/^rummage-backup-\d{4}-\d{2}-\d{2}\.json$/.test(dl.suggestedFilename()), `backup file named ${dl.suggestedFilename()}`);
  check(backup.bins.length === 2 && backup.photos.length === 2 && backup.photos[0].blob.startsWith('data:image/jpeg'), `backup holds 2 bins and 2 photos (${Math.round(fs.statSync(bp).size / 1024)} KB)`);

  // ---- delete a bin
  await page.tap('.drawer:has-text("Bin D")'); await page.tap('#editBtn'); await page.tap('#editDelete');
  await page.tap('#sheet [data-v="yes"]'); await page.waitForSelector('#home:not([hidden])');
  check(await page.$$eval('.drawer', a => a.length) === 1, 'delete a bin');
  check(await page.evaluate(async () => { const d = await new Promise(r => { const q = indexedDB.open('rummage'); q.onsuccess = () => r(q.result); }); return new Promise(r => { const q = d.transaction('photos').objectStore('photos').count(); q.onsuccess = () => r(q.result); }); }) === 1, 'its photo is deleted too');

  // ---- restore: merge brings Bin D back
  await page.tap('#settingsBtn');
  const fcP = page.waitForEvent('filechooser'); await page.tap('#sheet [data-v="import"]'); const fc = await fcP; await fc.setFiles(bp);
  await page.waitForSelector('#sheet [data-v="merge"]'); await page.tap('#sheet [data-v="merge"]');
  await page.waitForFunction(() => document.querySelectorAll('.drawer').length === 2, null, { timeout: 5000 }).catch(() => {});
  check(await page.$$eval('.drawer', a => a.length) === 2, 'restore (add) brings the deleted bin back');
  await page.waitForFunction(() => [...document.querySelectorAll('.drawer img')].length === 2 && [...document.querySelectorAll('.drawer img')].every(i => i.src.startsWith('blob')), null, { timeout: 5000 }).catch(() => {});
  check(await page.$$eval('.drawer img', a => a.filter(i => i.complete && i.naturalWidth > 0).length) === 2, 'restored photos show');

  // ---- samples, then replace restore removes them
  await page.tap('#settingsBtn'); await page.tap('#sheet [data-v="addSample"]'); await sleep(200);
  check(await page.$$eval('.drawer', a => a.length) === 6 && await page.isVisible('#sampleBanner'), 'sample bins added and flagged');
  check((await search('soldering iron')).length === 2, 'samples are searchable too');
  await page.fill('#q', '');
  await shot('07-samples');
  await page.tap('#bannerRemove'); await sleep(200);
  check(await page.$$eval('.drawer', a => a.length) === 2 && !(await page.isVisible('#sampleBanner')), 'remove sample bins leaves only real ones');
  await page.tap('#settingsBtn'); const fc2P = page.waitForEvent('filechooser'); await page.tap('#sheet [data-v="import"]'); await (await fc2P).setFiles(path.join(PH, 'notimage.jpg'));
  await sleep(300); check(await page.isVisible('#toast') && /not a Rummage backup/.test(await page.textContent('#toast')), 'a wrong file is refused for restore');
  await shot('08-settings-after');

  // ---- erase everything
  await page.tap('#settingsBtn'); await shot('09-settings'); await page.tap('#sheet [data-v="wipe"]'); await page.tap('#sheet [data-v="yes"]'); await sleep(300);
  check(await page.isVisible('#empty'), 'erase everything returns to the how-to');

  check(errors.length === 0, 'no script errors' + (errors.length ? ': ' + errors.join(' | ') : ''));
  console.log(`\n${passes} passed, ${fails} failed. Screens in ${OUT}`);
  await browser.close(); server.close(); process.exit(fails ? 1 : 0);
})().catch(e => { console.error(e); process.exit(2); });
