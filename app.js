'use strict';
// Rummage — shop bin inventory. Everything lives on this phone in IndexedDB (bins + photos).
const VERSION = '1.0.0';
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/* ================= storage ================= */
let dbp = null;
function db() {
  if (!dbp) dbp = new Promise((res, rej) => {
    const r = indexedDB.open('rummage', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('bins')) d.createObjectStore('bins', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('photos')) d.createObjectStore('photos', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}
const reqP = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
const doneP = t => new Promise((res, rej) => { t.oncomplete = () => res(); t.onerror = () => rej(t.error); t.onabort = () => rej(t.error || new Error('aborted')); });
async function getAll(store) { const d = await db(); return reqP(d.transaction(store).objectStore(store).getAll()); }
async function getOne(store, id) { const d = await db(); return reqP(d.transaction(store).objectStore(store).get(id)); }
async function putMany(store, vals) { const d = await db(); const t = d.transaction(store, 'readwrite'); const s = t.objectStore(store); vals.forEach(v => s.put(v)); return doneP(t); }
async function delMany(store, ids) { if (!ids.length) return; const d = await db(); const t = d.transaction(store, 'readwrite'); const s = t.objectStore(store); ids.forEach(id => s.delete(id)); return doneP(t); }
async function clearStore(store) { const d = await db(); const t = d.transaction(store, 'readwrite'); t.objectStore(store).clear(); return doneP(t); }

const S = { bins: [], thumbs: new Map(), fulls: new Map(), draft: null, viewer: null };
const binById = id => S.bins.find(b => b.id === id);
async function saveBin(bin) { bin.updated = Date.now(); await putMany('bins', [bin]); const i = S.bins.findIndex(b => b.id === bin.id); if (i < 0) S.bins.push(bin); else S.bins[i] = bin; }
async function removeBins(bins) {
  const photoIds = bins.flatMap(b => b.photos || []);
  await delMany('photos', photoIds); await delMany('bins', bins.map(b => b.id));
  photoIds.forEach(forgetPhoto);
  S.bins = S.bins.filter(b => !bins.includes(b));
}
function forgetPhoto(id) {
  for (const m of [S.thumbs, S.fulls]) { if (m.has(id)) { URL.revokeObjectURL(m.get(id)); m.delete(id); } }
}
async function photoURL(id, full) {
  const m = full ? S.fulls : S.thumbs;
  if (m.has(id)) return m.get(id);
  const p = await getOne('photos', id); if (!p) return null;
  const u = URL.createObjectURL(full ? p.blob : p.thumb); m.set(id, u); return u;
}
function fillPhotos(root) { // <img data-photo="id" data-full="1">
  root.querySelectorAll('img[data-photo]').forEach(async img => {
    const u = await photoURL(img.dataset.photo, !!img.dataset.full); if (u) img.src = u;
  });
}

/* ================= photos ================= */
async function loadImage(file) {
  const url = URL.createObjectURL(file);
  const img = new Image(); img.src = url;
  try { await img.decode(); } catch (e) { URL.revokeObjectURL(url); throw new Error('That file could not be read as a picture.'); }
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  return img;
}
const toBlob = (c, q) => new Promise((res, rej) => c.toBlob(b => b ? res(b) : rej(new Error('Could not save the picture.')), 'image/jpeg', q));
async function makePhoto(file) {
  const img = await loadImage(file);
  const W = img.naturalWidth, H = img.naturalHeight;
  const k = Math.min(1, 1600 / Math.max(W, H));
  const c = document.createElement('canvas'); c.width = Math.round(W * k); c.height = Math.round(H * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  const blob = await toBlob(c, 0.82);
  const T = 360, t = document.createElement('canvas'); t.width = T; t.height = T;
  const s = Math.max(T / W, T / H), tw = W * s, th = H * s;
  t.getContext('2d').drawImage(img, (T - tw) / 2, (T - th) / 2, tw, th);
  const thumb = await toBlob(t, 0.78);
  return { id: uid(), blob, thumb, w: c.width, h: c.height };
}

/* ================= search ================= */
const norm = s => String(s || '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9#/.]+/g, ' ').trim();
const words = s => norm(s).split(/\s+/).map(w => w.replace(/^[./]+|[./]+$/g, '')).filter(Boolean);
function stem(w) {
  if (w.length > 4 && w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (w.length > 4 && /(ses|xes|zes|ches|shes)$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}
function lev(a, b) {
  if (Math.abs(a.length - b.length) > 1) return 2;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function wordHit(q, w) { // 3 = starts with it, 1 = one letter off
  if (w.startsWith(q)) return 3;
  const sq = stem(q), sw = stem(w);
  if (sw.startsWith(sq)) return 3;
  if (sq.length >= 4 && (lev(sq, sw) <= 1 || lev(sq, sw.slice(0, sq.length)) <= 1)) return 1;
  return 0;
}
const textHit = (q, text) => words(text).reduce((m, w) => Math.max(m, wordHit(q, w)), 0);
function searchBins(query) {
  const qs = [...new Set(words(query))];
  if (!qs.length) return [];
  const out = [];
  for (const b of S.bins) {
    let score = 0, ok = true;
    const items = (b.items || []).map(it => ({ it, hits: qs.map(q => textHit(q, it.name)) }));
    for (let i = 0; i < qs.length; i++) {
      const q = qs[i];
      const best = Math.max(
        ...items.map(x => x.hits[i] * 3), textHit(q, b.label) * 2.5, textHit(q, b.where) * 1.5, textHit(q, b.notes), 0);
      if (!best) { ok = false; break; }
      score += best;
    }
    if (!ok) continue;
    const full = items.filter(x => x.hits.every(Boolean));
    const some = items.filter(x => x.hits.some(Boolean) && !full.includes(x));
    score += full.length ? 4 : 0;
    out.push({ bin: b, score, matched: [...full, ...some].map(x => x.it), labelHit: qs.some(q => textHit(q, b.label) || textHit(q, b.where)) });
  }
  return out.sort((a, b) => b.score - a.score || collator.compare(binName(a.bin), binName(b.bin)));
}
function highlight(text, query) {
  const qs = words(query);
  return String(text).split(/([A-Za-z0-9#/.’']+)/).map((part, i) => {
    if (i % 2 === 0) return esc(part);
    const w = norm(part).replace(/\s+/g, '').replace(/^[./]+|[./]+$/g, '');
    return w && qs.some(q => wordHit(q, w)) ? `<mark>${esc(part)}</mark>` : esc(part);
  }).join('');
}

/* ================= ui helpers ================= */
const binName = b => b.label || 'Unlabeled bin';
const PLACEHOLDER = '<svg class="ph" viewBox="0 0 48 48" aria-hidden="true"><path fill="currentColor" d="M6 14h36v26H6zm3 3v20h30V17zm7-9h16l3 6H13z"/><rect x="18" y="22" width="12" height="4" fill="currentColor"/></svg>';
function thumbHTML(b) {
  const p = (b.photos || [])[0];
  return `<div class="thumb">${p ? `<img data-photo="${esc(p)}" alt="">` : PLACEHOLDER}</div>`;
}
let toastT = 0;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => (t.hidden = true), 2400); }
function sheet(html, onClick) {
  const wrap = $('#sheetWrap'), el = $('#sheet');
  el.innerHTML = html; wrap.hidden = false;
  return new Promise(res => {
    const close = v => { wrap.hidden = true; wrap.onclick = null; el.onclick = null; res(v); };
    wrap.onclick = e => { if (e.target === wrap) close(null); };
    el.onclick = async e => {
      const b = e.target.closest('[data-v]'); if (!b) return;
      if (onClick) { const r = await onClick(b.dataset.v, b, close); if (r === false) return; }
      close(b.dataset.v);
    };
  });
}
function ask(title, msg, yes, danger) {
  return sheet(`<h3>${esc(title)}</h3>${msg ? `<p>${esc(msg)}</p>` : ''}<div class="stack">
    <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-yellow'}" data-v="yes">${esc(yes)}</button>
    <button type="button" class="btn btn-ghost" data-v="no">Cancel</button></div>`).then(v => v === 'yes');
}

/* ================= routing ================= */
function go(hash) { if (location.hash !== hash) location.hash = hash; else route(); }
function back(hash) { // replace, so the phone's own back gesture doesn't bounce between screens; never reloads the page
  if (hash) location.replace(hash);
  else { history.replaceState(null, '', location.pathname + location.search); route(); }
}
function show(id) { for (const s of ['home', 'bin', 'edit']) $('#' + s).hidden = s !== id; }
let homeScroll = 0;
async function route() {
  const h = location.hash.replace(/^#/, '');
  const [view, id] = h.split('/');
  if (!$('#home').hidden) homeScroll = scrollY;
  $('#sheetWrap').hidden = true; closeViewer();
  if (view === 'bin' && binById(id)) { renderBin(binById(id)); show('bin'); scrollTo(0, 0); }
  else if (view === 'edit' && binById(id)) { openEdit(binById(id)); show('edit'); scrollTo(0, 0); }
  else if (view === 'new') { openEdit(null); show('edit'); scrollTo(0, 0); }
  else { renderHome(); show('home'); scrollTo(0, homeScroll); }
}

/* ================= home ================= */
function renderHome() {
  const q = $('#q').value.trim();
  $('#qClear').hidden = !q;
  $('#sampleBanner').hidden = !S.bins.some(b => b.sample);
  const none = !S.bins.length;
  $('#empty').hidden = !none; $('#newBtn').hidden = none;
  $('#q').closest('.search-wrap').hidden = none;
  const list = $('#list'), head = $('#resultsHead');
  if (none) { list.innerHTML = ''; head.hidden = true; return; }
  if (!q) {
    head.hidden = false;
    const n = S.bins.length, items = S.bins.reduce((s, b) => s + (b.items || []).length, 0);
    head.textContent = `${n} bin${n === 1 ? '' : 's'} · ${items} thing${items === 1 ? '' : 's'} listed`;
    const groups = new Map();
    for (const b of S.bins) { const k = (b.where || '').trim() || 'No place set'; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(b); }
    const keys = [...groups.keys()].sort((a, b) => (a === 'No place set') - (b === 'No place set') || collator.compare(a, b));
    list.innerHTML = keys.map(k => `<h2 class="group-h">${esc(k)}</h2><div class="grid">${groups.get(k).sort((a, b) => collator.compare(binName(a), binName(b))).map(b => `
      <button type="button" class="drawer" data-open="${esc(b.id)}">${thumbHTML(b)}
        <span class="holder"><span class="tape">${esc(binName(b))}</span></span>
        <span class="meta">${(b.items || []).length} thing${(b.items || []).length === 1 ? '' : 's'}</span></button>`).join('')}</div>`).join('');
  } else {
    const res = searchBins(q);
    head.hidden = false;
    head.textContent = res.length ? (res.length === 1 ? 'Open this bin:' : `${res.length} bins have it, best match first:`) : '';
    if (!res.length) {
      head.hidden = true;
      list.innerHTML = `<div class="nothing"><p>No bin lists <b>${esc(q)}</b>.</p><p>Try a shorter word, like <b>${esc(words(q)[0]?.slice(0, 5) || q)}</b>.</p></div>`;
      return;
    }
    list.innerHTML = res.map(r => {
      const shown = r.matched.slice(0, 4);
      const more = r.matched.length - shown.length;
      return `<button type="button" class="hit" data-open="${esc(r.bin.id)}" data-q="1">${thumbHTML(r.bin)}
        <span class="hit-main"><span class="tape">${highlight(binName(r.bin), q)}</span>
        ${r.bin.where ? `<p class="where">${highlight(r.bin.where, q)}</p>` : ''}
        ${shown.length ? `<ul class="hit-items">${shown.map(it => `<li>${highlight(it.name, q)}</li>`).join('')}</ul>` : `<span class="hit-more">${r.labelHit ? 'The label matches' : 'Matched in the notes'}</span>`}
        ${more > 0 ? `<span class="hit-more">and ${more} more</span>` : ''}</span></button>`;
    }).join('');
  }
  fillPhotos(list);
}

/* ================= bin view ================= */
let flashItem = null;
function renderBin(b) {
  S.current = b.id;
  const ph = b.photos || [];
  $('#binPhotos').innerHTML = ph.length
    ? ph.map((p, i) => `<button type="button" data-view="${i}" aria-label="Open photo ${i + 1}"><img data-photo="${esc(p)}" data-full="1" alt=""></button>`).join('')
    : `<div class="nophoto">No photo yet. Tap Edit to add one.</div>`;
  $('#binLabel').textContent = binName(b);
  $('#binWhere').innerHTML = b.where ? `Lives on <b>${esc(b.where)}</b>` : 'No place set';
  const items = b.items || [];
  $('#binCount').textContent = items.length ? `· ${items.length}` : '';
  $('#binItems').innerHTML = items.length
    ? items.map(it => `<li${it.id === flashItem ? ' class="flash"' : ''}><button type="button" data-item="${esc(it.id)}">${esc(it.name)}</button></li>`).join('')
    : `<li class="none">Nothing listed yet.</li>`;
  flashItem = null;
  $('#binNotesWrap').hidden = !b.notes; $('#binNotes').textContent = b.notes || '';
  $('#binStamp').textContent = 'Updated ' + new Date(b.updated || b.created || Date.now()).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  fillPhotos($('#binPhotos'));
}
async function itemMenu(b, it) {
  const others = S.bins.filter(x => x.id !== b.id).sort((x, y) => collator.compare(binName(x), binName(y)));
  const v = await sheet(`<h3>${esc(it.name)}</h3><div class="stack">
    <button type="button" class="btn btn-steel" data-v="rename">Rename</button>
    ${others.length ? '<button type="button" class="btn btn-steel" data-v="move">Move to another bin</button>' : ''}
    <button type="button" class="btn btn-danger" data-v="del">Take it off this bin</button>
    <button type="button" class="btn btn-ghost" data-v="no">Cancel</button></div>`);
  if (v === 'del') {
    b.items = b.items.filter(x => x !== it); await saveBin(b); renderBin(b); toast(`Took ${it.name} off`);
  } else if (v === 'rename') {
    const nv = await sheet(`<h3>Rename</h3><input id="renameIn" type="text" value="${esc(it.name)}" aria-label="New name"><div class="stack">
      <button type="button" class="btn btn-yellow" data-v="ok">Save</button><button type="button" class="btn btn-ghost" data-v="no">Cancel</button></div>`,
      (val, btn, close) => { if (val === 'ok') { const t = $('#renameIn').value.trim(); if (!t) return false; close('ok:' + t); return false; } });
    if (nv && nv.startsWith('ok:')) { it.name = nv.slice(3); await saveBin(b); flashItem = it.id; renderBin(b); }
  } else if (v === 'move') {
    const to = await sheet(`<h3>Move ${esc(it.name)} to</h3><div class="stack">${others.map(o => `
      <button type="button" class="pick" data-v="${esc(o.id)}"><span class="tape tape-sm">${esc(binName(o))}</span>${o.where ? `<span class="where">${esc(o.where)}</span>` : ''}</button>`).join('')}
      <button type="button" class="btn btn-ghost" data-v="no">Cancel</button></div>`);
    const dest = to && binById(to);
    if (dest) {
      b.items = b.items.filter(x => x !== it); dest.items = [...(dest.items || []), it];
      await saveBin(b); await saveBin(dest); renderBin(b); toast(`Moved to ${binName(dest)}`);
    }
  }
}

/* ================= viewer ================= */
async function openViewer(i) {
  const b = binById(S.current); if (!b) return;
  S.viewer = { photos: b.photos, i };
  $('#viewer').hidden = false; await showViewer();
}
async function showViewer() {
  const v = S.viewer; $('#viewerScroll').classList.remove('zoom');
  $('#viewerImg').src = (await photoURL(v.photos[v.i], true)) || '';
  $('#viewerPrev').hidden = v.i <= 0; $('#viewerNext').hidden = v.i >= v.photos.length - 1;
}
function closeViewer() { $('#viewer').hidden = true; S.viewer = null; }

/* ================= edit ================= */
function openEdit(b) {
  const d = S.draft = b
    ? { id: b.id, isNew: false, label: b.label, where: b.where || '', notes: b.notes || '', photos: [...(b.photos || [])], items: (b.items || []).map(x => ({ ...x })), added: [], removed: [] }
    : { id: uid(), isNew: true, label: '', where: '', notes: '', photos: [], items: [], added: [], removed: [] };
  $('#editTitle').textContent = d.isNew ? 'New bin' : 'Edit bin';
  $('#fLabel').value = d.label; $('#fWhere').value = d.where; $('#fNotes').value = d.notes; $('#fItem').value = '';
  $('#labelErr').hidden = true; $('#editDelete').hidden = d.isNew;
  const wheres = [...new Set(S.bins.map(x => (x.where || '').trim()).filter(Boolean))].sort(collator.compare);
  $('#whereList').innerHTML = wheres.map(w => `<option value="${esc(w)}"></option>`).join('');
  if (d.isNew && !d.where && wheres.length && S.lastWhere) $('#fWhere').value = S.lastWhere; // adding a shelf's bins in a row
  renderDraftPhotos(); renderDraftItems();
}
function readDraft() {
  const d = S.draft; d.label = $('#fLabel').value.trim(); d.where = $('#fWhere').value.trim(); d.notes = $('#fNotes').value.trim();
  document.querySelectorAll('#fItems input').forEach(inp => { const it = d.items.find(x => x.id === inp.dataset.id); if (it) it.name = inp.value.trim(); });
  d.items = d.items.filter(x => x.name);
}
function renderDraftPhotos() {
  const g = $('#fPhotos');
  g.innerHTML = S.draft.photos.map(p => `<div class="pcell"><img data-photo="${esc(p)}" alt=""><button type="button" data-rmphoto="${esc(p)}" aria-label="Remove photo">×</button></div>`).join('');
  fillPhotos(g);
}
function renderDraftItems() {
  $('#fItems').innerHTML = S.draft.items.map(it => `<li><input type="text" data-id="${esc(it.id)}" value="${esc(it.name)}" aria-label="Item"><button type="button" data-rmitem="${esc(it.id)}" aria-label="Remove ${esc(it.name)}">×</button></li>`).join('');
}
function addDraftItems(text) {
  readDraft();
  const names = String(text).split(/\r?\n/).map(s => s.replace(/^[\s\-*•·]+/, '').trim()).filter(Boolean);
  names.forEach(name => S.draft.items.push({ id: uid(), name }));
  renderDraftItems();
  return names.length;
}
async function addPhotoFiles(files) {
  if (!files || !files.length) return;
  $('#photoBusy').hidden = false;
  try {
    for (const f of files) {
      const p = await makePhoto(f);
      await putMany('photos', [p]);
      S.draft.photos.push(p.id); S.draft.added.push(p.id);
    }
  } catch (e) { toast(e.message || 'That photo could not be saved.'); }
  $('#photoBusy').hidden = true;
  renderDraftPhotos();
}
async function saveDraft() {
  readDraft(); const d = S.draft;
  if (!d.label) { $('#labelErr').hidden = false; $('#fLabel').focus(); return; }
  const old = binById(d.id);
  const bin = { ...(old || { created: Date.now() }), id: d.id, label: d.label, where: d.where, notes: d.notes, photos: d.photos, items: d.items };
  await saveBin(bin);
  await delMany('photos', d.removed); d.removed.forEach(forgetPhoto);
  if (d.where) S.lastWhere = d.where;
  S.draft = null;
  toast(d.isNew ? 'Bin saved' : 'Saved');
  back('#bin/' + bin.id);
}
async function cancelDraft() {
  const d = S.draft; if (!d) return back('');
  await delMany('photos', d.added); d.added.forEach(forgetPhoto);
  S.draft = null;
  back(d.isNew ? '' : '#bin/' + d.id);
}

/* ================= samples ================= */
function sampleBins() {
  const mk = (label, where, items, notes) => ({ id: 'sample-' + uid(), sample: true, label, where, notes: notes || '', photos: [], created: Date.now(), updated: Date.now(), items: items.map(name => ({ id: uid(), name })) });
  return [
    mk('Sample bin A', 'Sample shelf 1', ['#8 wood screws, 1 1/4"', 'Drywall screws', 'Wall anchors', 'Finish nails']),
    mk('Sample bin B', 'Sample shelf 1', ['Soldering iron', 'Solder, 60/40', 'Heat shrink tubing', 'Helping hands'], 'Sample note: the iron tip spares are in the small tin.'),
    mk('Sample bin C', 'Sample shelf 2', ['Extension cords, 25 ft', 'Power strip', 'Zip ties', 'Velcro straps']),
    mk('Sample bin D', 'Sample shelf 2', ['1/4-20 bolts', 'Hex nuts', 'Fender washers', 'Allen keys']),
  ];
}
async function loadSamples() { const s = sampleBins(); await putMany('bins', s); S.bins.push(...s); renderHome(); toast('Added 4 sample bins'); }
async function removeSamples() { await removeBins(S.bins.filter(b => b.sample)); renderHome(); toast('Sample bins removed'); }

/* ================= backup ================= */
const blobToData = b => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(r.error); r.readAsDataURL(b); });
const dataToBlob = async u => (await fetch(u)).blob();
async function exportBackup() {
  const bins = await getAll('bins'), photos = await getAll('photos');
  const out = { app: 'rummage', format: 1, version: VERSION, exported: new Date().toISOString(), bins, photos: [] };
  for (const p of photos) out.photos.push({ id: p.id, w: p.w, h: p.h, blob: await blobToData(p.blob), thumb: await blobToData(p.thumb) });
  const day = new Date().toLocaleDateString('en-CA');
  const name = `rummage-backup-${day}.json`;
  const file = new File([JSON.stringify(out)], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: 'Rummage backup' }); toast('Backup ready'); return 'shared'; }
    catch (e) { if (e && e.name === 'AbortError') return 'cancelled'; }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name;
  document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  toast('Backup saved'); return 'downloaded';
}
async function importBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { toast('That file is not a Rummage backup.'); return; }
  if (!data || data.app !== 'rummage' || !Array.isArray(data.bins)) { toast('That file is not a Rummage backup.'); return; }
  const n = data.bins.length;
  const how = await sheet(`<h3>Restore ${n} bin${n === 1 ? '' : 's'}?</h3>
    <p>Backup from ${esc(new Date(data.exported).toLocaleString())}.</p><div class="stack">
    <button type="button" class="btn btn-yellow" data-v="merge">Add to what's here</button>
    <button type="button" class="btn btn-danger" data-v="replace">Replace everything here</button>
    <button type="button" class="btn btn-ghost" data-v="no">Cancel</button></div>`);
  if (how !== 'merge' && how !== 'replace') return;
  const photos = [];
  for (const p of data.photos || []) { try { photos.push({ id: p.id, w: p.w, h: p.h, blob: await dataToBlob(p.blob), thumb: await dataToBlob(p.thumb) }); } catch (e) { /* skip a bad photo */ } }
  if (how === 'replace') { await clearStore('bins'); await clearStore('photos'); S.thumbs.forEach(u => URL.revokeObjectURL(u)); S.fulls.forEach(u => URL.revokeObjectURL(u)); S.thumbs.clear(); S.fulls.clear(); }
  await putMany('photos', photos); await putMany('bins', data.bins);
  S.bins = await getAll('bins');
  renderHome(); toast(`Restored ${n} bin${n === 1 ? '' : 's'}`);
}

/* ================= settings ================= */
async function openSettings() {
  let est = '';
  try { const e = await navigator.storage.estimate(); est = `Using about ${(e.usage / 1048576).toFixed(1)} MB on this phone.`; } catch (e) { /* ignore */ }
  const nPhotos = S.bins.reduce((s, b) => s + (b.photos || []).length, 0);
  const hasSample = S.bins.some(b => b.sample);
  const v = await sheet(`<h3>Backup</h3>
    <p>Your bins and photos live only on this phone. Save a backup now and then, and after a big labeling session.</p>
    <div class="stack"><button type="button" class="btn btn-yellow" data-v="export">Save a backup</button>
    <button type="button" class="btn btn-steel" data-v="import">Restore from a backup</button></div>
    <div class="sec"><p>${S.bins.length} bins, ${nPhotos} photos. ${esc(est)}</p><div class="stack">
    ${hasSample ? '<button type="button" class="btn btn-steel" data-v="rmSample">Remove sample bins</button>' : '<button type="button" class="btn btn-ghost" data-v="addSample">Add sample bins</button>'}
    <button type="button" class="btn btn-danger" data-v="wipe">Erase everything</button></div></div>
    <p class="ver">Rummage ${VERSION}</p>`);
  if (v === 'export') { await exportBackup(); }
  else if (v === 'import') { $('#importFile').value = ''; $('#importFile').click(); }
  else if (v === 'addSample') await loadSamples();
  else if (v === 'rmSample') await removeSamples();
  else if (v === 'wipe') {
    if (await ask('Erase every bin and photo?', 'This cannot be undone. Save a backup first if you might want them back.', 'Erase everything', true)) {
      await removeBins([...S.bins]); await clearStore('photos'); renderHome(); toast('Erased');
    }
  }
}

/* ================= events ================= */
let qT = 0;
$('#q').addEventListener('input', () => { clearTimeout(qT); qT = setTimeout(renderHome, 60); });
$('#q').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#q').blur(); } });
$('#qClear').onclick = () => { $('#q').value = ''; renderHome(); $('#q').focus(); };
$('#list').addEventListener('click', e => { const b = e.target.closest('[data-open]'); if (b) { if (b.dataset.q) $('#q').blur(); go('#bin/' + b.dataset.open); } });
$('#newBtn').onclick = $('#emptyNew').onclick = () => go('#new');
$('#emptySample').onclick = loadSamples;
$('#bannerRemove').onclick = removeSamples;
$('#settingsBtn').onclick = openSettings;
$('#importFile').onchange = e => { const f = e.target.files[0]; if (f) importBackup(f); };

document.querySelectorAll('[data-back]').forEach(b => (b.onclick = () => back('')));
$('#editBtn').onclick = () => go('#edit/' + S.current);
$('#binItems').addEventListener('click', e => {
  const btn = e.target.closest('[data-item]'); const b = binById(S.current); if (!btn || !b) return;
  const it = (b.items || []).find(x => x.id === btn.dataset.item); if (it) itemMenu(b, it);
});
$('#quickAdd').addEventListener('submit', async e => {
  e.preventDefault(); const b = binById(S.current); const t = $('#quickInput').value.trim(); if (!b || !t) return;
  const names = t.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const added = names.map(name => ({ id: uid(), name }));
  b.items = [...(b.items || []), ...added]; await saveBin(b);
  $('#quickInput').value = ''; flashItem = added[added.length - 1].id; renderBin(b);
});
$('#binPhotos').addEventListener('click', e => { const b = e.target.closest('[data-view]'); if (b) openViewer(+b.dataset.view); });

$('#viewerClose').onclick = closeViewer;
$('#viewerScroll').onclick = () => $('#viewerScroll').classList.toggle('zoom');
$('#viewerPrev').onclick = () => { S.viewer.i--; showViewer(); };
$('#viewerNext').onclick = () => { S.viewer.i++; showViewer(); };

$('#editSave').onclick = saveDraft;
$('#editCancel').onclick = cancelDraft;
$('#editForm').addEventListener('submit', e => e.preventDefault());
$('#fLabel').addEventListener('input', () => ($('#labelErr').hidden = true));
$('#fItemAdd').onclick = () => { const n = addDraftItems($('#fItem').value); $('#fItem').value = ''; if (n) $('#fItem').focus(); };
$('#fItem').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); $('#fItemAdd').click(); } });
$('#fItem').addEventListener('paste', e => {
  const t = (e.clipboardData || window.clipboardData)?.getData('text') || '';
  if (/\n/.test(t)) { e.preventDefault(); addDraftItems(t); $('#fItem').value = ''; }
});
$('#fItems').addEventListener('click', e => {
  const b = e.target.closest('[data-rmitem]'); if (!b) return;
  readDraft(); S.draft.items = S.draft.items.filter(x => x.id !== b.dataset.rmitem); renderDraftItems();
});
$('#fPhotos').addEventListener('click', e => {
  const b = e.target.closest('[data-rmphoto]'); if (!b) return;
  const id = b.dataset.rmphoto; S.draft.photos = S.draft.photos.filter(x => x !== id);
  if (S.draft.added.includes(id)) { S.draft.added = S.draft.added.filter(x => x !== id); delMany('photos', [id]); forgetPhoto(id); }
  else S.draft.removed.push(id);
  renderDraftPhotos();
});
for (const id of ['#fCamera', '#fLibrary']) $(id).addEventListener('change', async e => { const files = [...e.target.files]; e.target.value = ''; await addPhotoFiles(files); });
$('#editDelete').onclick = async () => {
  const b = binById(S.draft.id); if (!b) return;
  const n = (b.items || []).length;
  if (await ask(`Delete ${binName(b)}?`, `Its photo${(b.photos || []).length === 1 ? '' : 's'} and ${n} listed thing${n === 1 ? '' : 's'} go with it.`, 'Delete bin', true)) {
    await delMany('photos', S.draft.added); await removeBins([b]); S.draft = null; toast('Bin deleted'); back('');
  }
};

window.addEventListener('hashchange', route);
document.addEventListener('dblclick', e => e.preventDefault(), { passive: false });
document.addEventListener('gesturestart', e => e.preventDefault(), { passive: false });

/* ================= start ================= */
(async () => {
  try { S.bins = await getAll('bins'); }
  catch (e) { S.bins = []; toast('Storage is not available in this browser.'); }
  route();
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* ignore */ }
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
})();
window.Rummage = { S, searchBins, words, stem, VERSION, exportBackup, ready: () => true };
