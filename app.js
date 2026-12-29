import * as P from './vendor/pdf.js';
import { extract, stats, layout, stitch, stitchInside, textOf } from './engine.js';
P.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.js', import.meta.url).href;

const $ = i => document.getElementById(i), root = document.documentElement;
const el = (t, c, x) => { const e = document.createElement(t); if (c) e.className = c; if (x != null) e.textContent = x; return e; };
const ls = { get(k, d) { try { return JSON.parse(localStorage.getItem('reflow.' + k)) ?? d; } catch (e) { return d; } }, set(k, v) { try { localStorage.setItem('reflow.' + k, JSON.stringify(v)); } catch (e) {} } };
let tt; const toast = (m, ms = 6000) => { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(tt); tt = setTimeout(() => $('toast').hidden = true, ms); };

// ---------- almacén: IndexedDB, con memoria como respaldo ----------
const mem = { docs: new Map(), pages: new Map(), files: new Map() }; let noDisk = false;
const dbp = new Promise(res => { try { const r = indexedDB.open('reflow', 1); r.onupgradeneeded = () => ['docs', 'pages', 'files'].forEach(s => r.result.createObjectStore(s)); r.onsuccess = () => res(r.result); r.onerror = () => res(null); } catch (e) { res(null); } });
async function tx(s, mode, fn) { const d = await dbp; if (!d) throw 0; return new Promise((ok, no) => { const t = d.transaction(s, mode), r = fn(t.objectStore(s)); t.oncomplete = () => ok(r && r.result); t.onerror = t.onabort = () => no(t.error); }); }
const put = async (s, k, v) => { mem[s].set(k, v); try { await tx(s, 'readwrite', o => o.put(v, k)); if (s === 'pages') mem[s].delete(k); } catch (e) { if (!noDisk) { noDisk = true; toast('No hay espacio para guardar: este libro se perderá al cerrar.'); } } };
const get = async (s, k) => { if (mem[s].has(k)) return mem[s].get(k); try { return await tx(s, 'readonly', o => o.get(k)); } catch (e) {} };
const all = async () => { let a = []; try { a = await tx('docs', 'readonly', o => o.getAll()); } catch (e) {} const m = new Map(a.map(d => [d.id, d])); mem.docs.forEach((v, k) => m.set(k, v)); return [...m.values()]; };
const del = async id => { mem.docs.delete(id); mem.files.delete(id); for (const s of ['docs', 'files']) try { await tx(s, 'readwrite', o => o.delete(id)); } catch (e) {} for (const k of [...mem.pages.keys()]) if (k.startsWith(id + ':')) mem.pages.delete(k); try { await tx('pages', 'readwrite', o => o.delete(IDBKeyRange.bound(id + ':', id + ':\uffff'))); } catch (e) {} };
const pk = (id, n) => id + ':' + String(n).padStart(5, '0');

// ---------- biblioteca ----------
$('artA').innerHTML = Array.from({ length: 34 }, (_, i) => `<i style="width:${i % 7 == 6 ? 55 : 100}%"></i>`).join('');
$('artB').innerHTML = [100, 92, 100, 60, 100, 96, 100, 88, 45].map(w => `<i style="width:${w}%"></i>`).join('');
let urls = [];
async function library() {
  const ds = (await all()).sort((a, b) => b.at - a.at); urls.forEach(URL.revokeObjectURL); urls = [];
  $('none').hidden = ds.length > 0;
  $('books').replaceChildren(...ds.map(d => {
    const w = el('div', 'book'), b = el('button'), c = el('span', 'cov'), bar = el('span', 'bar'), f = el('b'), x = el('button', 'del', 'Quitar');
    if (d.cover) { const u = URL.createObjectURL(d.cover); urls.push(u); c.style.backgroundImage = `url(${u})`; }
    const pc = Math.round(100 * (d.pr ?? ((d.page || 1) - 1) / d.n)) + ' %'; f.style.width = pc.replace(' ', ''); bar.append(f);
    b.append(c, bar, el('strong', '', d.name), el('small', '', pc + ' leído')); b.onclick = () => openBook(d.id);
    x.setAttribute('aria-label', 'Quitar ' + d.name); x.onclick = () => { $('delName').textContent = d.name; $('delOk').onclick = async () => { $('dDel').close(); await del(d.id); library(); }; $('dDel').showModal(); };
    w.append(b, x); return w;
  }));
}
const loadPdf = data => P.getDocument({ data, isEvalSupported: false, useSystemFonts: true, verbosity: 0 }).promise;
$('file').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  toast('Abriendo ' + f.name + '…');
  try {
    const buf = await f.arrayBuffer(), blob = new Blob([buf], { type: 'application/pdf' }), pdf = await loadPdf(new Uint8Array(buf));
    const meta = await pdf.getMetadata().catch(() => null), t = meta?.info?.Title?.trim();
    const d = { id: 'd' + Date.now().toString(36), name: t && t.length > 4 && !/untitled|sin título|anonymous|microsoft|\.(docx?|indd|pdf|tex)$/i.test(t) ? t : f.name.replace(/\.pdf$/i, ''), n: pdf.numPages, at: Date.now(), done: 0, page: 1 };
    const c = await raster(await pdf.getPage(1), 360); d.cover = await toBlob(c, 'image/jpeg', .8); free(c);
    await put('files', d.id, blob); await put('docs', d.id, d); $('toast').hidden = true; openBook(d.id, pdf);
  } catch (err) { console.error(err); toast(err?.name === 'PasswordException' ? 'Este PDF tiene contraseña. Quítasela y vuelve a abrirlo.' : 'No he podido abrir ese archivo. Comprueba que sea un PDF.'); }
};

// ---------- imágenes ----------
async function raster(page, width) { const w = page.getViewport({ scale: 1 }).width, v = page.getViewport({ scale: width / w }), c = document.createElement('canvas'); c.width = v.width; c.height = v.height; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); await page.render({ canvasContext: x, viewport: v }).promise; return c; }
const toBlob = (c, t, q) => new Promise(r => c.toBlob(r, t, q)), free = c => { c.width = c.height = 0; };
async function crop(page, bl, w) {
  const figs = bl.filter(b => b.t === 'fig'); if (!figs.length) return;
  const c = await raster(page, figs.every(f => f.k === 'page') ? 1200 : 1700), s = c.width / w;
  for (const f of figs) { const b = f.box, o = document.createElement('canvas'); o.width = Math.max(1, (b.x1 - b.x0) * s); o.height = Math.max(1, (b.y1 - b.y0) * s); o.getContext('2d').drawImage(c, b.x0 * s, b.y0 * s, o.width, o.height, 0, 0, o.width, o.height); f.w = o.width; f.h = o.height; f.rel = (b.x1 - b.x0) / w; f.img = await toBlob(o, f.k === 'img' || f.k === 'page' ? 'image/jpeg' : 'image/png', .85); free(o); }
  free(c);
}

// ---------- lector paginado ----------
// El libro se parte en tramos (capítulos). Cada tramo es un multicolumna con una columna por pantalla.
let doc = null, pdf = null, run = 0, cur = 1, data = [], chunks = [], home = new Map(), ci = -1, pi = 0, W = 0, imgs = [], converting = false, spot = null;
const track = $('text'), meas = $('meas'), stage = $('stage');
async function getPdf() { if (!pdf) { const f = await get('files', doc.id); pdf = await loadPdf(new Uint8Array(await f.arrayBuffer())); } return pdf; }

async function openBook(id, ready) {
  const me = ++run; doc = await get('docs', id); if (!doc) { ls.set('open', null); return library(); }
  pdf = ready || null; data = []; chunks = []; home = new Map(); spot = null; ci = -1; pi = 0; cur = 1; track.replaceChildren(); ls.set('open', id);
  $('home').hidden = true; $('read').hidden = false; $('read').classList.remove('off'); document.body.classList.add('lock'); applySet(); size();
  $('name').textContent = doc.name; $('msg').textContent = 'Preparando el libro…'; $('msg').hidden = false; status();
  const want = doc.a || (doc.page > 1 ? { id: `b${doc.page}-0`, f: 0 } : null); let placed = false;
  const place = end => { if (placed || !chunks.length) return; if (want && !home.has(want.id) && !end) return; placed = true; $('msg').hidden = true; goTo(want && home.has(want.id) ? want.id : chunks[0].items[0].id, want?.f || 0); clearTimeout(bt); bt = setTimeout(() => { if (me === run) $('read').classList.add('off'); }, 1800); if (!ls.get('tip', 0)) { ls.set('tip', 1); toast('Desliza o toca los lados para pasar página. Toca el centro para ver los controles.'); } };
  await Promise.race([document.fonts?.load(`${S.fs}px ${S.ff}`).catch(() => {}), new Promise(r => setTimeout(r, 1200))]); if (me !== run) return;
  // páginas ya convertidas
  const old = await stored(id, doc.done); if (me !== run) return;
  old.forEach((bl, i) => add(i + 1, bl)); doc.done = old.length; converting = doc.done < doc.n;
  if (doc.done) { track.lang = meas.lang = lang(); place(!converting); }
  if (!converting) return finish(me);
  // conversión del resto, página a página
  try {
    const p = await getPdf(); if (!doc.st) { doc.st = await sample(p); if (me !== run) return; await put('docs', id, doc); }
    if (doc.st.scanned) toast('Este PDF está escaneado: no tiene texto, así que verás las páginas como imagen.');
    for (let n = doc.done + 1; n <= doc.n; n++) {
      let bl; const page = await p.getPage(n), last = data[n - 1];
      try { const g = await extract(page, P.OPS); bl = stitchInside(layout(g, doc.st, n)); await crop(page, bl, g.w); }
      catch (e) { console.error('página', n, e); const v = page.getViewport({ scale: 1 }); bl = [{ t: 'fig', k: 'page', box: { x0: 0, y0: 0, x1: v.width, y1: v.height } }]; await crop(page, bl, v.width).catch(() => bl = []); }
      page.cleanup(); if (me !== run) return;
      if (last && last.length && stitch(last, bl)) { await put('pages', pk(id, n - 1), last); refresh(n - 1); }
      await put('pages', pk(id, n), bl); if (me !== run) return;
      doc.done = n; if (n % 5 === 0 || n === doc.n) await put('docs', id, doc);
      add(n, bl); if (n < 4) track.lang = meas.lang = lang();
      place(n === doc.n); status(); await idle();
    }
    converting = false; place(true); finish(me);
  } catch (e) { console.error(e); if (me === run) { converting = false; $('msg').hidden = true; status(); toast('La conversión se ha parado. Vuelve a abrir el libro para seguir.'); } }
}
const idle = () => new Promise(r => setTimeout(r, 0));
async function stored(id, n) { const out = []; let l = null; try { l = await tx('pages', 'readonly', o => o.getAll(IDBKeyRange.bound(id + ':', id + ':\uffff'))); } catch (e) {} if (l && l.length >= n) return l.slice(0, n); for (let i = 1; i <= n; i++) { const b = await get('pages', pk(id, i)); if (!b) break; out.push(b); } return out; }
async function sample(p) {
  const n = p.numPages, ns = new Set(); if (n <= 30) for (let i = 1; i <= n; i++) ns.add(i); else for (let k = 0; k < 8; k++) for (let j = 0; j < 4; j++) ns.add(Math.min(n, 3 + Math.floor(k * (n - 6) / 8) + j));
  const a = []; for (const i of [...ns]) { const g = await p.getPage(i); a.push(await extract(g, P.OPS, false)); g.cleanup(); }
  return stats(a);
}
async function finish(me) {
  if (me !== run) return; status(); measure();
  if (doc.toc === undefined) { try { doc.toc = await outline(await getPdf()); } catch (e) { doc.toc = null; } if (me === run) put('docs', doc.id, doc); }
}
async function outline(p) {
  const o = await p.getOutline(); if (!o || !o.length) return null; const out = [];
  const walk = async (l, d) => { for (const i of l) { try { const t = typeof i.dest === 'string' ? await p.getDestination(i.dest) : i.dest; if (t) out.push({ s: i.title, d, p: typeof t[0] === 'object' ? await p.getPageIndex(t[0]) + 1 : t[0] + 1 }); } catch (e) {} if (d < 2 && i.items?.length) await walk(i.items, d + 1); } };
  await walk(o, 0); return out.length ? out : null;
}
// idioma del texto: decide cómo se parten las palabras al justificar
function lang() {
  const t = ' ' + data.slice(1, 25).flat().map(textOf).join(' ').toLowerCase().slice(0, 60000) + ' ';
  const w = { es: 'el los las que con una por del', en: 'the and of to that with is for', fr: 'les des une est dans pour qui sur', pt: 'uma não com dos para os são ao', it: 'che della gli per sono nel alla il', de: 'der die und das ist den nicht mit', ca: 'els amb una per és dels les aquest' };
  return Object.entries(w).map(([l, s]) => [l, s.split(' ').reduce((c, x) => c + t.split(' ' + x + ' ').length - 1, 0)]).sort((a, b) => b[1] - a[1])[0][0];
}

// ---------- tramos ----------
function add(n, bl) {
  data[n] = bl; let touched = false;
  bl.forEach((b, k) => {
    let c = chunks[chunks.length - 1]; const np = c ? n - c.n0 : 0;
    if (!c || b.t === 'h' && (b.l === 1 && c.len > 1500 || b.l === 2 && np >= 12) || np >= 40 && b.t !== 'fig' && k === 0 || b.k === 'page' && np >= 12) chunks.push(c = { items: [], n0: n, len: 0, pages: 0, pg: new Map() });
    const it = { id: `b${n}-${k}`, n, b }; c.items.push(it); c.len += b.r ? textOf(b).length : 300; c.pages = 0; home.set(it.id, chunks.length - 1);
    if (chunks.length - 1 === ci) { track.append(node(it, true)); touched = true; }
  });
  if (touched) count();
}
function refresh(n) { // el último párrafo de la página n ha crecido
  for (const c of chunks) for (const it of c.items) if (it.n === n) { c.pages = 0; if (chunks[ci] === c && it.b.t === 'p') { const e = $(it.id); if (e) e.replaceWith(node(it, true)); } }
  if (ci >= 0) count();
}
function node({ id, n, b }, live) {
  let e;
  if (b.t === 'fig') {
    e = el('figure'); if (b.img) { const i = el('img', b.k === 'img' || b.k === 'page' ? '' : 'vec'); i.width = b.w; i.height = b.h; i.alt = { eq: 'Fórmula', vec: 'Tabla o gráfico', page: 'Página ' + n }[b.k] || 'Imagen'; i.style.width = Math.min(100, Math.max(b.k === 'eq' ? 30 : 45, b.rel * 135)) + '%'; i.decoding = 'async'; if (live) { i.src = URL.createObjectURL(b.img); imgs.push(i.src); } e.append(i); }
  } else {
    e = el(b.t === 'h' ? 'h' + (b.l + 1) : b.t === 'code' ? 'pre' : 'p', b.t === 'note' ? 'note' : b.t === 'cap' ? 'cap' : b.li ? 'li' : '');
    for (const [s, f] of b.r) { let x = document.createTextNode(s); if (f & 1 && b.t !== 'h') { const q = el('strong'); q.append(x); x = q; } if (f & 2) { const q = el('em'); q.append(x); x = q; } if (f & 4) { const q = el('sup'); q.append(x); x = q; } e.append(x); }
  }
  if (live) e.id = id; else e.dataset.id = id;
  return e;
}

// ---------- páginas ----------
function size() {
  W = stage.clientWidth; const st = getComputedStyle(track), H = stage.clientHeight - parseFloat(st.paddingTop) - parseFloat(st.paddingBottom), m = Math.round(Math.max(S.mx, (W - S.fs * 36) / 2));
  for (const t of [track, meas]) { t.style.setProperty('--m', m + 'px'); t.style.setProperty('--cw', W - 2 * m + 'px'); t.style.setProperty('--h', Math.floor(H) + 'px'); }
}
const pagesOf = t => Math.max(1, Math.ceil(t.scrollWidth / W - .02));
function count() { chunks[ci].pages = pagesOf(track); shown(); }
function draw(i) { imgs.forEach(URL.revokeObjectURL); imgs = []; ci = i; track.replaceChildren(...chunks[i].items.map(it => node(it, true))); chunks[i].pages = pagesOf(track); }
const slide = (x, ms) => { track.style.transition = ms ? `transform ${ms}ms cubic-bezier(.25,.7,.3,1)` : 'none'; track.style.transform = `translate3d(${x}px,0,0)`; };
const calm = matchMedia('(prefers-reduced-motion:reduce)');
function settle(ms = 240) { slide(-pi * W, calm.matches ? 0 : ms); shown(); keep(); }
function turn(d) {
  if (ci < 0) return; const c = chunks[ci], t = pi + d;
  if (t >= 0 && t < c.pages) { pi = t; settle(); spot = anchor(); return; }
  const n = ci + d; if (n < 0 || n >= chunks.length) { settle(160); if (d > 0) toast(converting ? 'El resto todavía se está convirtiendo.' : 'Has llegado al final.'); return; }
  draw(n); pi = d > 0 ? 0 : chunks[n].pages - 1; slide(-pi * W + d * W, 0); track.offsetWidth; settle(); spot = anchor();
}
// ancla: bloque y fracción del bloque al principio de la página, para no perder el sitio al cambiar la letra
function anchor() {
  if (ci < 0) return null; const x0 = track.getBoundingClientRect().left + pi * W;
  for (const e of track.children) { const r = [...e.getClientRects()]; if (!r.length || r[r.length - 1].right <= x0 + 1) continue; const h = r.reduce((a, q) => a + q.height, 0) || 1; let u = 0; for (const q of r) { if (q.right > x0 + 1) break; u += q.height; } return { id: e.id, f: u / h }; }
  return track.lastChild ? { id: track.lastChild.id, f: 0 } : null;
}
const frags = (e, t) => { const l = t.getBoundingClientRect().left; return [...e.getClientRects()].map(q => [Math.max(0, Math.floor((q.left - l + 1) / W)), q.height]); };
function pageIn(fr, f) { if (!fr.length) return 0; let u = 0, p = fr[0][0]; if (f > 0) { const h = fr.reduce((a, z) => a + z[1], 0) * (f + .002); for (const z of fr) { p = z[0]; u += z[1]; if (u > h) break; } } return p; }
function goTo(id, f = 0) {
  if (!home.has(id)) { toast('Esa parte todavía se está convirtiendo.'); return null; }
  if (home.get(id) !== ci) draw(home.get(id)); const e = $(id);
  pi = Math.min(chunks[ci].pages - 1, pageIn(frags(e, track), f)); spot = { id, f }; settle(0); return e;
}
let sv; function keep() { clearTimeout(sv); const me = run; sv = setTimeout(() => { if (me !== run) return; const a = spot || anchor(); if (!a) return; doc.a = a; doc.page = cur; doc.at = Date.now(); const [p, t] = book(); doc.pr = t ? p / t : (cur - 1) / doc.n; put('docs', doc.id, doc); }, 300); }

// recuento del libro entero, tramo a tramo y sin bloquear
let mt = 0;
async function measure() {
  const me = ++mt, r = run;
  for (let i = 0; i < chunks.length; i++) {
    const c = chunks[i]; if (c.pages && c.pg.size === c.items.length || converting && i === chunks.length - 1) continue;
    meas.replaceChildren(...c.items.map(it => node(it, false))); const n = pagesOf(meas), x = new Map([...meas.children].map(e => [e.dataset.id, frags(e, meas)])); c.pg = x;
    if (i !== ci) c.pages = n; status(); await idle(); if (me !== mt || r !== run) return;
  }
  meas.replaceChildren(); status();
}
const before = i => { let s = 0; for (let k = 0; k < i; k++) { if (!chunks[k].pages) return null; s += chunks[k].pages; } return s; };
function book() { const b = ci < 0 ? null : before(ci), t = converting ? null : before(chunks.length); return [b === null ? null : b + pi + 1, t]; }
const pageOf = (id, f = 0) => { const i = home.get(id), b = i === undefined ? null : before(i), q = chunks[i]?.pg.get(id); return b === null || !q ? '' : 'pág. ' + (b + pageIn(q, f) + 1); };
function shown() { const a = anchor(); if (a) cur = +a.id.slice(1).split('-')[0]; status(); ribbon(); }
let seeking = false;
function status() {
  if (!doc) return; const [p, t] = book(), s = p ? (t ? `${p} de ${t}` : `${p}`) : ''; $('foot').textContent = s;
  $('pos').textContent = converting ? `Convirtiendo ${Math.round(100 * (doc.done || 0) / doc.n)} %` : s || '…'; const k = $('seek'); k.disabled = !t; if (t && !seeking) { k.max = t; k.value = p || 1; }
}
$('seek').oninput = e => { seeking = true; $('pos').textContent = `${e.target.value} de ${e.target.max}`; };
$('seek').onchange = e => { seeking = false; let v = +e.target.value - 1; for (let i = 0; i < chunks.length; i++) { if (v < chunks[i].pages) { if (i !== ci) draw(i); pi = Math.min(v, chunks[i].pages - 1); settle(0); spot = anchor(); return; } v -= chunks[i].pages; } };

// gestos: deslizar, tocar los lados, tocar el centro
let g = null, bt; const picked = () => String(getSelection()).length > 0;
$('read').addEventListener('pointerdown', () => clearTimeout(bt), true);
stage.addEventListener('pointerdown', e => { if (e.button || !e.isPrimary) return; g = { x: e.clientX, y: e.clientY, t: e.timeStamp, on: false, sel: picked() }; });
addEventListener('pointermove', e => { if (!g || !e.isPrimary || ci < 0) return; const dx = e.clientX - g.x, dy = e.clientY - g.y; if (!g.on) { if (e.pointerType === 'mouse' || picked() || Math.abs(dx) < 9 || Math.abs(dx) < Math.abs(dy)) return; g.on = true; } const end = dx < 0 ? pi === chunks[ci].pages - 1 && ci === chunks.length - 1 : pi === 0 && ci === 0; slide(-pi * W + dx * (end ? .25 : 1), 0); });
addEventListener('pointerup', e => {
  if (!g || !e.isPrimary) return; const q = g, dx = e.clientX - q.x, dt = e.timeStamp - q.t; g = null; if (ci < 0) return;
  if (q.on) return Math.abs(dx) > W * .2 || Math.abs(dx) > 25 && Math.abs(dx) / dt > .3 ? turn(dx < 0 ? 1 : -1) : settle(160);
  if (q.sel || picked() || dt > 450 || Math.abs(dx) > 9 || Math.abs(e.clientY - q.y) > 9) return;
  if (e.clientX > W - 60 && e.clientY < 70 && $('read').classList.contains('off')) return mark();
  const x = e.clientX / W, i = e.target.closest?.('figure')?.querySelector('img');
  if (x < .27) turn(-1); else if (x > .73) turn(1); else if (i) setTimeout(() => big(i.src, i.alt), 30); else $('read').classList.toggle('off');
  if (x < .27 || x > .73) $('read').classList.add('off');
});
addEventListener('pointercancel', () => { if (g?.on && ci >= 0) settle(160); g = null; });
addEventListener('keydown', e => { if ($('read').hidden || document.querySelector('dialog[open]') || /INPUT/.test(e.target.tagName)) return; const d = { ArrowRight: 1, PageDown: 1, ArrowLeft: -1, PageUp: -1 }[e.key]; if (d) { e.preventDefault(); turn(d); } });
$('back').onclick = () => { run++; mt++; clearTimeout(sv); const a = spot || anchor(); if (a) { doc.a = a; put('docs', doc.id, doc); } pdf?.destroy(); pdf = null; imgs.forEach(URL.revokeObjectURL); imgs = []; ls.set('open', null); ci = -1; chunks = []; $('foot').textContent = ''; $('read').hidden = true; track.replaceChildren(); meas.replaceChildren(); document.body.classList.remove('lock'); delete root.dataset.read; $('home').hidden = false; scrollTo(0, 0); library(); };

// ajustes
const S = { fs: 19, lh: 1.5, mx: 24, ff: 'Literata,Georgia,serif', th: '', ...ls.get('set', {}) };
const OPT = { ff: [['Libro', 'Literata,Georgia,serif'], ['Legible', "'Atkinson Hyperlegible',system-ui,sans-serif"], ['Sistema', 'system-ui,sans-serif']], th: [['Auto', ''], ['Claro', 'light'], ['Sepia', 'sepia'], ['Oscuro', 'dark']] };
function applySet() { const r = $('read').style; r.setProperty('--fs', S.fs + 'px'); r.setProperty('--lh', S.lh); r.setProperty('--ff', S.ff); if (S.th && !$('read').hidden) root.dataset.read = S.th; else delete root.dataset.read; for (const k in OPT) [...$(k).children].forEach((b, i) => b.setAttribute('aria-pressed', OPT[k][i][1] === S[k])); }
let rt;
function relay(fn) { // recoloca todo sin perder el sitio
  if ($('read').hidden || ci < 0) return fn?.(); const h0 = spot || anchor(); fn?.(); size(); mt++; chunks.forEach(c => { c.pages = 0; c.pg = new Map(); }); chunks[ci].pages = pagesOf(track); if (h0) goTo(h0.id, h0.f);
  clearTimeout(rt); rt = setTimeout(measure, 350);
}
function change(k, v) { S[k] = v; ls.set('set', S); k === 'th' ? applySet() : relay(applySet); }
for (const k of ['fs', 'lh', 'mx']) { $(k).value = S[k]; $(k).oninput = e => change(k, +e.target.value); }
for (const k in OPT) $(k).append(...OPT[k].map(([t, v]) => { const b = el('button', '', t); b.onclick = () => change(k, v); return b; }));
$('bSet').onclick = () => $('dSet').showModal();
new ResizeObserver(() => { if (!$('read').hidden && stage.clientWidth) relay(); }).observe(stage);
document.fonts?.addEventListener?.('loadingdone', () => relay());

// índice
const norm = s => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const ord = id => { const [n, k] = id.slice(1).split('-'); return n * 1e5 + +k; };
function chapters() {
  const items = chunks.flatMap(c => c.items), sq = s => norm(s).replace(/[^\p{L}\d]/gu, '');
  if (doc.toc) return doc.toc.map(h => { const t = sq(h.s), on = items.filter(i => i.n === h.p); return { s: h.s, d: h.d, id: (on.find(i => { const x = i.b.t === 'h' && sq(textOf(i.b)); return x && t && (x.includes(t) || t.includes(x)); }) || on[0] || items.find(i => i.n > h.p))?.id }; }).filter(h => h.id);
  const out = []; // sin índice propio: títulos detectados; "Capítulo 3" se une con el título que lleva debajo
  items.forEach((i, x) => { if (i.b.t !== 'h' || i.b.l > 3) return; const s = textOf(i.b), l = out[out.length - 1]; if (l && l.x === x - 1 && /^(cap[íi]tulo|chapter|parte|part)?\s*(\d+|[ivxlc]+|\p{L}+)$/iu.test(l.s)) { l.s += ' · ' + s; l.x = -1; } else out.push({ s, d: i.b.l - 1, id: i.id, x }); });
  const m = Math.min(...out.map(h => h.d)); out.forEach(h => h.d -= m); return out;
}
function tab(k) { for (const [b, v] of [['tToc', 'toc'], ['tMar', 'marks']]) { $(b).setAttribute('aria-pressed', v === k); $(v).hidden = v !== k; } k === 'toc' ? listToc() : listMarks(); if (!$('dToc').open) $('dToc').showModal(); $('dToc').scrollTop = 0; $('toc').querySelector('[aria-current]')?.scrollIntoView({ block: 'center' }); }
function listToc() {
  const l = chapters(), a = anchor(), now = a ? l.filter(h => home.get(h.id) === ci ? pageIn(frags($(h.id), track), 0) <= pi : ord(h.id) <= ord(a.id)).pop() : null;
  $('toc').replaceChildren(...(l.length ? l.map(h => { const b = el('button'); b.style.paddingInlineStart = 10 + h.d * 18 + 'px'; if (h === now) b.setAttribute('aria-current', 'true'); b.append(el('span', '', h.s), el('small', '', pageOf(h.id))); b.onclick = () => { $('dToc').close(); goTo(h.id); $('read').classList.add('off'); }; return b; }) : [el('p', 'none', converting ? 'Todavía no ha aparecido ningún capítulo. El libro se está convirtiendo.' : 'Este PDF no trae índice y no he detectado títulos de capítulo.')]));
}
$('bToc').onclick = () => tab('toc'); $('bMar').onclick = $('tMar').onclick = () => tab('marks'); $('tToc').onclick = () => tab('toc');

// marcadores: guardan un punto del texto, así que siguen en su sitio aunque cambie la letra
const here = () => ci < 0 ? [] : (doc.bm || []).filter(m => home.get(m.id) === ci && pageIn(frags($(m.id), track), m.f) === pi);
function ribbon() { const on = here().length > 0; $('rib').toggleAttribute('hidden', !on); $('bMark').setAttribute('aria-pressed', on); $('bMark').setAttribute('aria-label', on ? 'Quitar marcador de esta página' : 'Marcar esta página'); }
function mark() {
  if (ci < 0) return; const h = here();
  if (h.length) { doc.bm = doc.bm.filter(m => !h.includes(m)); toast('Marcador quitado', 1500); }
  else { const a = anchor(); if (!a) return; const b = chunks[ci].items.find(i => i.id === a.id).b, s = textOf(b); let i = Math.floor(s.length * a.f); if (i) i = s.indexOf(' ', i) + 1; doc.bm = [...(doc.bm || []), { ...a, s: b.r ? s.slice(i, i + 110) : 'Página con imagen', at: Date.now() }]; toast('Página marcada', 1500); }
  put('docs', doc.id, doc); ribbon();
}
$('bMark').onclick = mark;
function listMarks() {
  const l = [...(doc.bm || [])].sort((a, b) => ord(a.id) - ord(b.id) || a.f - b.f), cs = chapters();
  $('marks').replaceChildren(...(l.length ? l.map(m => {
    const w = el('div', 'mk'), b = el('button'), x = el('button', 'del', 'Quitar'), c = cs.filter(h => ord(h.id) <= ord(m.id)).pop();
    b.append(el('span', '', m.s + (m.s.length > 109 ? '…' : '')), el('small', '', [pageOf(m.id, m.f), c?.s].filter(Boolean).join(' · '))); b.onclick = () => { $('dToc').close(); goTo(m.id, m.f) && $('read').classList.add('off'); };
    x.setAttribute('aria-label', 'Quitar marcador: ' + m.s.slice(0, 40)); x.onclick = () => { doc.bm = doc.bm.filter(q => q !== m); put('docs', doc.id, doc); ribbon(); listMarks(); }; w.append(b, x); return w;
  }) : [el('p', 'none', 'Aún no has marcado ninguna página. Toca la esquina superior derecha de la página, o el icono del marcador.')]));
}
// búsqueda
$('bFind').onclick = () => { $('dFind').showModal(); $('q').focus(); }; let qt;
$('q').oninput = () => { clearTimeout(qt); qt = setTimeout(() => {
  const q = norm($('q').value.trim()), r = []; let c = 0;
  if (q.length > 1) for (const ch of chunks) for (const it of ch.items) { if (!it.b.r) continue; const s = textOf(it.b), i = norm(s).indexOf(q); if (i >= 0) { c++; if (r.length < 150) r.push([it, i, s]); } }
  $('nres').textContent = q.length < 2 ? '' : c ? `${c} ${c === 1 ? 'párrafo' : 'párrafos'}${c > 150 ? ', se muestran 150' : ''}${converting ? ' en lo convertido hasta ahora' : ''}` : 'Sin resultados.';
  $('res').replaceChildren(...r.map(([it, i, s]) => { const e = el('button'), a = Math.max(0, i - 40); e.append((a ? '…' : '') + s.slice(a, i), el('mark', 'hit', s.slice(i, i + q.length)), s.slice(i + q.length, i + q.length + 60), el('small', '', pageOf(it.id))); e.onclick = () => { $('dFind').close(); const t = goTo(it.id, i / s.length); if (t) { t.classList.add('hit'); setTimeout(() => t.classList.remove('hit'), 2200); } }; return e; }));
}, 160); };

// página original e imágenes ampliadas
const big = (src, t) => { const i = el('img'); i.src = src; i.alt = t; $('view').className = ''; $('view').replaceChildren(i); $('pn').textContent = t; $('zoom').textContent = 'Ampliar'; $('dPage').showModal(); };
$('orig').onclick = async () => { $('view').className = ''; $('view').replaceChildren(el('p', 'in', 'Cargando la página…')); $('zoom').textContent = 'Ampliar'; $('pn').textContent = 'PDF, página ' + cur; $('dPage').showModal(); try { const c = await raster(await (await getPdf()).getPage(cur), 1800); $('view').replaceChildren(c); } catch (e) { $('view').replaceChildren(el('p', 'in', 'No he podido mostrar la página original.')); } };
$('zoom').onclick = () => $('zoom').textContent = $('view').classList.toggle('big') ? 'Ajustar' : 'Ampliar';
document.querySelectorAll('[data-x]').forEach(b => b.onclick = () => b.closest('dialog').close());
document.querySelectorAll('dialog').forEach(d => d.addEventListener('click', e => { if (e.target === d) d.close(); }));

// ---------- solo en la versión instalable ----------
if (document.querySelector('link[rel=manifest]')) {
  navigator.serviceWorker?.register('sw.js').catch(e => console.error(e));
  const inst = navigator.standalone || matchMedia('(display-mode:standalone)').matches, ios = /iPhone|iPad/.test(navigator.userAgent) || navigator.maxTouchPoints > 1 && /Mac/.test(navigator.userAgent);
  $('inst').hidden = inst || !ios; $('copy').hidden = false;
  // copia: cabecera JSON + los PDF originales; al restaurar se vuelven a convertir
  $('save').onclick = async () => {
    const ds = await all(); if (!ds.length) return toast('Todavía no hay libros que guardar.');
    const hs = [], fs = []; for (const d of ds) { const f = await get('files', d.id); if (!f) continue; const { cover, st, ...m } = d; hs.push({ ...m, done: 0, size: f.size }); fs.push(f); }
    const h = new TextEncoder().encode(JSON.stringify(hs)), t = new Date(), name = `Reflow copia ${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}.reflow`;
    const out = new File(['REFLOW1\n' + String(h.length).padStart(10, '0') + '\n', h, ...fs], name, { type: 'application/octet-stream' });
    if (ios && navigator.canShare?.({ files: [out] })) { try { return await navigator.share({ files: [out] }); } catch (e) { if (e.name === 'AbortError') return; } }
    const a = el('a'); a.href = URL.createObjectURL(out); a.download = name; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  };
  $('back2').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const h = await f.slice(0, 19).text(); if (!h.startsWith('REFLOW1\n')) throw 0; const n = +h.slice(8, 18); let o = 19 + n, c = 0; const have = new Set((await all()).map(d => d.id)); toast('Restaurando…', 60000);
      for (const { size, ...d } of JSON.parse(await f.slice(19, 19 + n).text())) {
        const b = f.slice(o, o + size, 'application/pdf'); o += size; if (have.has(d.id)) continue; const buf = await b.arrayBuffer();
        await put('files', d.id, new Blob([buf], { type: 'application/pdf' })); const p = await loadPdf(new Uint8Array(buf)), k = await raster(await p.getPage(1), 360); d.cover = await toBlob(k, 'image/jpeg', .8); free(k); p.destroy(); await put('docs', d.id, d); c++;
      }
      toast(c ? `${c} ${c === 1 ? 'libro restaurado' : 'libros restaurados'}.` : 'Esos libros ya estaban en tu biblioteca.'); library();
    } catch (x) { console.error(x); toast('Ese archivo no es una copia de Reflow o está dañado.'); }
  };
}
try { navigator.storage?.persist?.(); } catch (e) {}
const last = ls.get('open', null); last ? openBook(last) : library();
