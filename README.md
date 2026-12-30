# Rummage

Shop bin inventory for the phone. Label a bin on the shelf, add it here with a photo and a list of what's inside, then search "screw" or "soldering iron" and it tells you which bin to open.

- Works offline. Bins and photos are stored on the phone (IndexedDB), never uploaded.
- Search handles plurals, one-letter typos, shelf names and notes.
- Settings (gear) has Save a backup / Restore from a backup (a .json file with photos inside).
- Add to Home Screen from Safari's Share menu to use it like an app.

Test: `NODE_PATH=/opt/node-tools/node_modules node tests/e2e.js` (Playwright, iPhone-size play-through).
