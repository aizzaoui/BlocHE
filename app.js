/* MedBase – bibliothèque de PDF par rubriques avec recherche plein texte.
   Tout est stocké localement dans le navigateur (IndexedDB) : rien n'est envoyé sur Internet. */
(() => {
'use strict';

const DEFAULT_SECTIONS = ['Réanimation', 'Anesthésie', 'Échographie', 'Pharmacologie', 'Protocoles', 'Cours'];
const $ = id => document.getElementById(id);
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- IndexedDB ---------- */
let db;
function openDB() {
  return new Promise((res, rej) => {
    const r = indexedDB.open('medbase', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('sections', { keyPath: 'id' });
      d.createObjectStore('docs', { keyPath: 'id' });
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('pages', { keyPath: 'id' }).createIndex('docId', 'docId');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}
const tx = (stores, mode, fn) => new Promise((res, rej) => {
  const t = db.transaction(stores, mode);
  const out = fn(t);
  t.oncomplete = () => res(out && out.result !== undefined ? out.result : out);
  t.onerror = t.onabort = () => rej(t.error);
});
const getAll = store => new Promise((res, rej) => {
  const r = db.transaction(store).objectStore(store).getAll();
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const getOne = (store, key) => new Promise((res, rej) => {
  const r = db.transaction(store).objectStore(store).get(key);
  r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
});
const put = (store, val) => tx(store, 'readwrite', t => t.objectStore(store).put(val));

/* ---------- État ---------- */
const S = { sections: [], docs: [], pages: [], sec: 'all', q: '' };

/* Normalisation qui conserve la longueur : minuscules, sans accents. */
function norm(s) {
  let o = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c.charCodeAt(0) < 128) { o += c.toLowerCase(); continue; }
    const d = c.normalize('NFD')[0] || c;
    o += (d.toLowerCase()[0]) || d;
  }
  return o;
}
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const secName = id => (S.sections.find(s => s.id === id) || {}).name || '—';
const fmtSize = b => b > 1048576 ? (b / 1048576).toFixed(1) + ' Mo' : Math.max(1, Math.round(b / 1024)) + ' Ko';

function toast(msg, ms = 3500) {
  const t = $('toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => t.hidden = true, ms);
}

/* ---------- Boîtes de dialogue ---------- */
function dialog(html, setup) {
  return new Promise(resolve => {
    const w = $('dialogWrap'), d = $('dialog');
    d.innerHTML = html; w.hidden = false;
    const close = v => { w.hidden = true; d.innerHTML = ''; resolve(v); };
    d.querySelector('.cancel').onclick = () => close(null);
    w.onclick = e => { if (e.target === w) close(null); };
    setup(d, close);
  });
}
function askText(title, value = '') {
  return dialog(`<h2>${esc(title)}</h2><input type="text" value="${esc(value)}" maxlength="120">
    <div class="btns"><button class="cancel">Annuler</button><button class="ok">OK</button></div>`, (d, close) => {
    const i = d.querySelector('input'); i.focus(); i.select();
    const go = () => { const v = i.value.trim(); close(v || null); };
    d.querySelector('.ok').onclick = go;
    i.onkeydown = e => { if (e.key === 'Enter') go(); if (e.key === 'Escape') close(null); };
  });
}
function confirmBox(title, text, label = 'Supprimer') {
  return dialog(`<h2>${esc(title)}</h2><div>${esc(text)}</div>
    <div class="btns"><button class="cancel">Annuler</button><button class="ok danger">${esc(label)}</button></div>`,
    (d, close) => { d.querySelector('.ok').onclick = () => close(true); });
}
function pickSection(title, current) {
  const opts = S.sections.map(s => `<option value="${s.id}" ${s.id === current ? 'selected' : ''}>${esc(s.name)}</option>`).join('');
  return dialog(`<h2>${esc(title)}</h2><select>${opts}</select>
    <div class="btns"><button class="cancel">Annuler</button><button class="ok">OK</button></div>`,
    (d, close) => { d.querySelector('.ok').onclick = () => close(d.querySelector('select').value); });
}

/* ---------- Rendu : barre latérale ---------- */
function renderSidebar() {
  const count = id => S.docs.filter(d => d.sectionId === id).length;
  let h = `<button class="sec ${S.sec === 'all' ? 'on' : ''}" data-s="all">📚 Tous les documents<span class="n">${S.docs.length}</span></button>`;
  for (const s of S.sections) h += `<button class="sec ${S.sec === s.id ? 'on' : ''}" data-s="${s.id}">${esc(s.name)}<span class="n">${count(s.id)}</span></button>`;
  $('sections').innerHTML = h;
  const pages = S.pages.length;
  $('stats').textContent = `${S.docs.length} document${S.docs.length > 1 ? 's' : ''} · ${pages} pages indexées`;
}

/* ---------- Rendu : vue principale ---------- */
function render() {
  renderSidebar();
  if (S.q.trim().length >= 2) return renderSearch();
  const all = S.sec === 'all';
  const docs = S.docs.filter(d => all || d.sectionId === S.sec).sort((a, b) => a.title.localeCompare(b.title, 'fr'));
  const title = all ? 'Tous les documents' : secName(S.sec);
  let h = `<div class="row" style="justify-content:space-between"><div><h1>${esc(title)}</h1>
    <p class="sub">${docs.length} document${docs.length > 1 ? 's' : ''}</p></div>`;
  if (!all) h += `<div class="row"><button class="mini" id="renSec">Renommer la rubrique</button><button class="mini del" id="delSec">Supprimer la rubrique</button></div>`;
  h += `</div>`;
  if (!docs.length) {
    h += `<div class="empty"><p><strong>Aucun document ici pour l'instant.</strong></p>
      <p>Cliquez sur « Ajouter des PDF » ou glissez vos fichiers dans la fenêtre${all ? '' : ' : ils seront classés dans cette rubrique'}.</p></div>`;
  } else {
    h += '<div class="docs">' + docs.map(d => `<div class="doc" data-open="${d.id}" tabindex="0" role="button">
      <div class="t">${esc(d.title)}</div>
      <div class="m">${all ? esc(secName(d.sectionId)) + ' · ' : ''}${d.pageCount} p. · ${fmtSize(d.size)}</div>
      <div class="act"><button class="mini" data-ren="${d.id}">Renommer</button><button class="mini" data-mov="${d.id}">Déplacer</button><button class="mini del" data-del="${d.id}">Supprimer</button></div>
    </div>`).join('') + '</div>';
  }
  $('view').innerHTML = h;
}

/* ---------- Recherche ---------- */
function search(q) {
  const terms = [...new Set(norm(q).split(/\s+/).filter(t => t.length >= 2))];
  if (!terms.length) return [];
  const scope = S.sec === 'all' ? null : S.sec;
  const byDoc = new Map();
  const docOf = new Map(S.docs.map(d => [d.id, d]));
  for (const d of S.docs) {
    if (scope && d.sectionId !== scope) continue;
    const nt = norm(d.title);
    if (terms.every(t => nt.includes(t))) byDoc.set(d.id, { doc: d, titleHit: true, hits: [], score: 100 });
  }
  for (const p of S.pages) {
    const doc = docOf.get(p.docId);
    if (!doc || (scope && doc.sectionId !== scope)) continue;
    let score = 0, ok = true;
    for (const t of terms) {
      let i = p.norm.indexOf(t), n = 0;
      if (i < 0) { ok = false; break; }
      while (i >= 0 && n < 50) { n++; i = p.norm.indexOf(t, i + t.length); }
      score += n;
    }
    if (!ok) continue;
    let e = byDoc.get(doc.id);
    if (!e) { e = { doc, titleHit: false, hits: [], score: 0 }; byDoc.set(doc.id, e); }
    e.hits.push({ page: p.page, score, p });
    e.score += score;
  }
  const out = [...byDoc.values()];
  out.forEach(e => e.hits.sort((a, b) => b.score - a.score));
  out.sort((a, b) => b.score - a.score);
  return { terms, results: out };
}

function snippet(p, terms) {
  const n = p.norm;
  let first = Infinity;
  for (const t of terms) { const i = n.indexOf(t); if (i >= 0 && i < first) first = i; }
  const a = Math.max(0, first - 70), b = Math.min(n.length, first + 170);
  const raw = p.text.slice(a, b), nn = n.slice(a, b);
  const iv = [];
  for (const t of terms) { let i = nn.indexOf(t); while (i >= 0) { iv.push([i, i + t.length]); i = nn.indexOf(t, i + t.length); } }
  iv.sort((x, y) => x[0] - y[0]);
  const m = [];
  for (const v of iv) { const l = m[m.length - 1]; if (l && v[0] <= l[1]) l[1] = Math.max(l[1], v[1]); else m.push([...v]); }
  let h = '', pos = 0;
  for (const [s, e] of m) { h += esc(raw.slice(pos, s)) + '<mark>' + esc(raw.slice(s, e)) + '</mark>'; pos = e; }
  h += esc(raw.slice(pos));
  return (a > 0 ? '… ' : '') + h + (b < n.length ? ' …' : '');
}

function renderSearch() {
  const { terms, results } = search(S.q);
  const scope = S.sec === 'all' ? 'dans toute la bibliothèque' : `dans « ${secName(S.sec)} »`;
  let h = `<h1>Résultats</h1><p class="sub">${results.length} document${results.length > 1 ? 's' : ''} pour « ${esc(S.q.trim())} » ${esc(scope)}</p>`;
  if (!results.length) h += `<div class="empty">Aucun résultat. Essayez moins de mots, ou un autre terme.${S.sec !== 'all' ? ' La recherche est limitée à cette rubrique : choisissez « Tous les documents » pour élargir.' : ''}</div>`;
  for (const e of results) {
    const shown = e.hits.slice(0, 4);
    h += `<div class="res"><h3>${esc(e.doc.title)}</h3><div class="where">${esc(secName(e.doc.sectionId))} · ${e.hits.length} page${e.hits.length > 1 ? 's' : ''} correspondante${e.hits.length > 1 ? 's' : ''}</div>`;
    if (!shown.length) h += `<button class="hit" data-open="${e.doc.id}" data-page="1"><span class="pg">Titre</span>Ouvrir le document</button>`;
    for (const x of shown) h += `<button class="hit" data-open="${e.doc.id}" data-page="${x.page}"><span class="pg">p. ${x.page}</span>${snippet(x.p, terms)}</button>`;
    if (e.hits.length > shown.length) h += `<div class="where" style="margin:6px 0 0">+ ${e.hits.length - shown.length} autre${e.hits.length - shown.length > 1 ? 's' : ''} page${e.hits.length - shown.length > 1 ? 's' : ''}</div>`;
    h += '</div>';
  }
  $('view').innerHTML = h;
}

/* ---------- Import et indexation ---------- */
let importing = false;
async function importFiles(files) {
  files = [...files].filter(f => /pdf$/i.test(f.type) || /\.pdf$/i.test(f.name));
  if (!files.length) return toast('Aucun fichier PDF reconnu.');
  if (importing) return toast('Un import est déjà en cours.');
  if (!S.sections.length) return toast('Créez d\'abord une rubrique.');
  importing = true;
  const sectionId = S.sec === 'all' ? S.sections[0].id : S.sec;
  const prog = $('progress'), bar = $('bar'), txt = $('progressText');
  prog.hidden = false;
  let okCount = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    try {
      txt.textContent = `Indexation ${i + 1}/${files.length} : ${f.name}`;
      bar.style.width = '0%';
      const buf = await f.arrayBuffer();
      const pdf = await pdfjsLib.getDocument({ data: buf.slice(0) }).promise;
      const id = uid();
      const recs = [];
      for (let p = 1; p <= pdf.numPages; p++) {
        const page = await pdf.getPage(p);
        const tc = await page.getTextContent();
        const text = tc.items.map(it => it.str + (it.hasEOL ? '\n' : ' ')).join('').replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();
        recs.push({ id: id + ':' + p, docId: id, page: p, text });
        page.cleanup();
        bar.style.width = Math.round(p / pdf.numPages * 100) + '%';
        if (p % 5 === 0) await new Promise(r => setTimeout(r, 0));
      }
      const doc = { id, sectionId, title: f.name.replace(/\.pdf$/i, '').replace(/[_]+/g, ' '),
        size: f.size, pageCount: pdf.numPages, added: Date.now() };
      await tx(['docs', 'pages', 'files'], 'readwrite', t => {
        t.objectStore('files').put({ id, blob: new Blob([buf], { type: 'application/pdf' }) });
        t.objectStore('docs').put(doc); recs.forEach(r => t.objectStore('pages').put(r)); });
      S.docs.push(doc);
      recs.forEach(r => { r.norm = norm(r.text); S.pages.push(r); });
      const noText = recs.every(r => r.text.length < 5);
      if (noText) toast(`« ${f.name} » semble être un scan sans texte : il est lisible mais non recherchable.`, 6000);
      okCount++;
      render();
    } catch (e) {
      console.error(e);
      toast(`Impossible de lire « ${f.name} » (fichier protégé ou corrompu).`, 6000);
    }
  }
  prog.hidden = true; importing = false;
  if (okCount) toast(`${okCount} document${okCount > 1 ? 's' : ''} ajouté${okCount > 1 ? 's' : ''}.`);
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch (_) {}
}

/* ---------- Visionneuse ---------- */
const R = { pdf: null, boxes: [], vps: [], zoom: 1, obs: null, rendered: new Set(), page: 1 };
async function openDoc(docId, page = 1) {
  const rec = await getOne('files', docId), meta = S.docs.find(d => d.id === docId);
  if (!rec || !meta) return toast('Document introuvable.');
  $('rTitle').textContent = meta.title;
  $('reader').hidden = false;
  document.body.style.overflow = 'hidden';
  $('rBody').innerHTML = '<div style="color:#fff;text-align:center;padding:30px">Chargement…</div>';
  try {
    const buf = await rec.blob.arrayBuffer();
    if (R.pdf) R.pdf.destroy();
    R.pdf = await pdfjsLib.getDocument({ data: buf }).promise;
    R.vps = [];
    for (let i = 1; i <= R.pdf.numPages; i++) { const p = await R.pdf.getPage(i); R.vps.push(p.getViewport({ scale: 1 })); }
    $('rCount').textContent = '/ ' + R.pdf.numPages;
    $('rPage').max = R.pdf.numPages;
    R.zoom = 1;
    layout(page);
  } catch (e) { console.error(e); $('rBody').innerHTML = '<div style="color:#fff;padding:30px">Impossible d\'afficher ce document.</div>'; }
}
function layout(goto) {
  const body = $('rBody');
  body.innerHTML = '';
  R.boxes = []; R.rendered = new Set();
  if (R.obs) R.obs.disconnect();
  const width = Math.max(240, (body.clientWidth - 28)) * R.zoom;
  R.obs = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) renderPage(+e.target.dataset.n); }), { root: body, rootMargin: '700px 0px' });
  R.vps.forEach((vp, i) => {
    const b = document.createElement('div');
    b.className = 'pgbox'; b.dataset.n = i + 1;
    b.style.width = width + 'px'; b.style.height = (width * vp.height / vp.width) + 'px';
    b.innerHTML = '<div class="ph">Page ' + (i + 1) + '</div>';
    body.appendChild(b); R.boxes.push(b); R.obs.observe(b);
  });
  if (goto) goPage(goto, true);
}
async function renderPage(n) {
  if (R.rendered.has(n) || !R.pdf) return;
  R.rendered.add(n);
  const pdf = R.pdf, box = R.boxes[n - 1];
  try {
    const page = await pdf.getPage(n);
    const cssW = parseFloat(box.style.width), vp0 = page.getViewport({ scale: 1 });
    const scale = cssW / vp0.width * Math.min(window.devicePixelRatio || 1, 2);
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
    await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    if (R.pdf === pdf && R.boxes[n - 1] === box) { box.innerHTML = ''; box.appendChild(c); }
  } catch (e) { R.rendered.delete(n); }
}
function goPage(n, instant) {
  n = Math.min(Math.max(1, n | 0), R.boxes.length);
  const b = R.boxes[n - 1]; if (!b) return;
  $('rBody').scrollTop = b.offsetTop - 8;
  $('rPage').value = n; R.page = n;
}
function closeReader() {
  $('reader').hidden = true; document.body.style.overflow = '';
  if (R.obs) R.obs.disconnect();
  if (R.pdf) { R.pdf.destroy(); R.pdf = null; }
  $('rBody').innerHTML = '';
}

/* ---------- Actions sur les documents / rubriques ---------- */
async function renameDoc(id) {
  const d = S.docs.find(x => x.id === id); const t = await askText('Renommer le document', d.title); if (!t) return;
  const rec = await getOne('docs', id); rec.title = t; await put('docs', rec); d.title = t; render();
}
async function moveDoc(id) {
  const d = S.docs.find(x => x.id === id); const s = await pickSection('Déplacer vers la rubrique', d.sectionId); if (!s) return;
  const rec = await getOne('docs', id); rec.sectionId = s; await put('docs', rec); d.sectionId = s; render();
}
async function deleteDoc(id) {
  const d = S.docs.find(x => x.id === id);
  if (!await confirmBox('Supprimer ce document ?', `« ${d.title} » sera retiré de la bibliothèque et de l'index.`)) return;
  await tx(['docs', 'pages', 'files'], 'readwrite', t => {
    t.objectStore('docs').delete(id); t.objectStore('files').delete(id);
    const ix = t.objectStore('pages').index('docId').openKeyCursor(IDBKeyRange.only(id));
    ix.onsuccess = () => { const c = ix.result; if (c) { t.objectStore('pages').delete(c.primaryKey); c.continue(); } };
  });
  S.docs = S.docs.filter(x => x.id !== id); S.pages = S.pages.filter(p => p.docId !== id);
  render();
}
async function addSection() {
  const n = await askText('Nom de la nouvelle rubrique'); if (!n) return;
  const s = { id: uid(), name: n, order: Date.now() };
  await put('sections', s); S.sections.push(s); S.sec = s.id; $('q').value = ''; S.q = ''; render();
  $('sidebar').classList.remove('open');
}
async function renameSection() {
  const s = S.sections.find(x => x.id === S.sec); const n = await askText('Renommer la rubrique', s.name); if (!n) return;
  s.name = n; await put('sections', s); render();
}
async function deleteSection() {
  const s = S.sections.find(x => x.id === S.sec);
  if (S.docs.some(d => d.sectionId === s.id)) return toast('Cette rubrique contient des documents : déplacez-les ou supprimez-les d\'abord.', 5000);
  if (!await confirmBox('Supprimer la rubrique ?', `La rubrique « ${s.name} » (vide) sera supprimée.`)) return;
  await tx('sections', 'readwrite', t => t.objectStore('sections').delete(s.id));
  S.sections = S.sections.filter(x => x.id !== s.id); S.sec = 'all'; render();
}

/* ---------- Événements ---------- */
function bind() {
  $('sections').onclick = e => {
    const b = e.target.closest('[data-s]'); if (!b) return;
    S.sec = b.dataset.s; render(); $('sidebar').classList.remove('open');
  };
  $('addSection').onclick = addSection;
  $('menuBtn').onclick = () => $('sidebar').classList.toggle('open');
  $('importBtn').onclick = () => $('fileInput').click();
  $('fileInput').onchange = e => { importFiles(e.target.files); e.target.value = ''; };
  let t;
  $('q').oninput = e => { clearTimeout(t); t = setTimeout(() => { S.q = e.target.value; render(); }, 180); };
  $('q').onkeydown = e => { if (e.key === 'Escape') { e.target.value = ''; S.q = ''; render(); } };
  $('view').onclick = e => {
    const el = e.target;
    const ren = el.closest('[data-ren]'), mov = el.closest('[data-mov]'), del = el.closest('[data-del]');
    if (ren) return renameDoc(ren.dataset.ren);
    if (mov) return moveDoc(mov.dataset.mov);
    if (del) return deleteDoc(del.dataset.del);
    if (el.closest('#renSec')) return renameSection();
    if (el.closest('#delSec')) return deleteSection();
    const o = el.closest('[data-open]');
    if (o) openDoc(o.dataset.open, +o.dataset.page || 1);
  };
  $('view').onkeydown = e => { const o = e.target.closest && e.target.closest('.doc'); if (o && e.target === o && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openDoc(o.dataset.open); } };
  $('rClose').onclick = closeReader;
  $('rPrev').onclick = () => goPage(R.page - 1);
  $('rNext').onclick = () => goPage(R.page + 1);
  $('rPage').onchange = e => goPage(+e.target.value);
  const zoom = f => { const keep = R.page; R.zoom = Math.min(3, Math.max(0.5, R.zoom * f)); layout(keep); };
  $('rZoomIn').onclick = () => zoom(1.25);
  $('rZoomOut').onclick = () => zoom(0.8);
  $('rBody').onscroll = () => {
    const top = $('rBody').scrollTop + 60;
    let n = 1;
    for (let i = 0; i < R.boxes.length; i++) { if (R.boxes[i].offsetTop <= top) n = i + 1; else break; }
    if (n !== R.page) { R.page = n; $('rPage').value = n; }
  };
  document.addEventListener('keydown', e => {
    if ($('reader').hidden) return;
    if (e.key === 'Escape') closeReader();
    else if (e.target.tagName !== 'INPUT') { if (e.key === 'ArrowRight' || e.key === 'PageDown') goPage(R.page + 1); if (e.key === 'ArrowLeft' || e.key === 'PageUp') goPage(R.page - 1); }
  });
  let dragN = 0;
  addEventListener('dragenter', e => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { dragN++; $('drop').hidden = false; } });
  addEventListener('dragleave', () => { dragN = Math.max(0, dragN - 1); if (!dragN) $('drop').hidden = true; });
  addEventListener('dragover', e => e.preventDefault());
  addEventListener('drop', e => { e.preventDefault(); dragN = 0; $('drop').hidden = true; if (e.dataTransfer.files.length) importFiles(e.dataTransfer.files); });
}

/* ---------- Démarrage ---------- */
async function init() {
  if (typeof pdfjsLib === 'undefined') { $('view').innerHTML = '<div class="empty">Le moteur PDF n\'a pas pu être chargé (dossier « lib » manquant).</div>'; return; }
  pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js';
  bind();
  try {
    db = await openDB();
  } catch (e) {
    $('view').innerHTML = '<div class="empty">Le stockage local du navigateur est indisponible (navigation privée ?). L\'application ne peut pas enregistrer vos documents.</div>';
    return;
  }
  S.sections = (await getAll('sections')).sort((a, b) => a.order - b.order);
  if (!S.sections.length) {
    S.sections = DEFAULT_SECTIONS.map((name, i) => ({ id: uid(), name, order: i }));
    await tx('sections', 'readwrite', t => S.sections.forEach(s => t.objectStore('sections').put(s)));
  }
  S.docs = await getAll('docs');
  S.pages = (await getAll('pages')).map(p => (p.norm = norm(p.text), p));
  render();
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    try { navigator.serviceWorker.register('sw.js'); } catch (_) {}
  }
}
init();
})();
