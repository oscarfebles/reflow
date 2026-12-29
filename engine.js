// Motor de reflow: convierte páginas de pdf.js en bloques de texto reordenados.
// Sin DOM: se puede probar en Node y reutilizar dentro de una app nativa.

const med = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const mul = (m, n) => [m[0]*n[0]+m[2]*n[1], m[1]*n[0]+m[3]*n[1], m[0]*n[2]+m[2]*n[3], m[1]*n[2]+m[3]*n[3], m[0]*n[4]+m[2]*n[5]+m[4], m[1]*n[4]+m[3]*n[5]+m[5]];
const boxOf = (m, x0, y0, x1, y1) => {
  const p = [[x0,y0],[x1,y0],[x0,y1],[x1,y1]].map(([x, y]) => [m[0]*x+m[2]*y+m[4], m[1]*x+m[3]*y+m[5]]);
  const xs = p.map(q => q[0]), ys = p.map(q => q[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
const area = b => Math.max(0, b.x1 - b.x0) * Math.max(0, b.y1 - b.y0);
const inside = (it, b, pad = 2) => { const cx = (it.x0 + it.x1) / 2, cy = it.y - it.size * .3; return cx > b.x0 - pad && cx < b.x1 + pad && cy > b.y0 - pad && cy < b.y1 + pad; };

// ---------- 1. Extracción ----------
export async function extract(page, OPS, withGraphics = true) {
  const vp = page.getViewport({ scale: 1 });
  let ops = null;
  if (withGraphics) { try { ops = await page.getOperatorList(); } catch (e) { ops = null; } }
  const tc = await page.getTextContent();
  const fonts = {};
  const font = n => {
    if (fonts[n]) return fonts[n];
    let name = '', st = tc.styles[n] || {};
    try { if (page.commonObjs.has(n)) name = page.commonObjs.get(n).name || ''; } catch (e) {}
    return fonts[n] = {
      b: /bold|black|heavy|semibold|demi|CMBX|-Bd|\.B(\b|I)/i.test(name), i: /ital|obliq|CMTI|-It\b/i.test(name),
      math: /CMMI|CMSY|CMEX|MSAM|MSBM|Math|Symbol/i.test(name),
      mono: /mono|courier|consol|menlo|CMTT|typewriter/i.test(name) || st.fontFamily === 'monospace'
    };
  };
  const items = []; let sp = false;
  for (const t of tc.items) {
    if (t.str === undefined) continue;
    if (!t.str.trim()) { if (t.str || t.hasEOL) sp = true; continue; }
    const m = mul(vp.transform, t.transform), size = Math.hypot(m[2], m[3]);
    if (Math.abs(m[1]) > Math.abs(m[0]) * .2 || size < 1) { sp = false; continue; } // texto girado: marcas de agua, sellos
    const x0 = m[4], y = m[5];
    if (y < -5 || y > vp.height + 5 || x0 > vp.width + 5) continue;
    items.push({ s: t.str, x0, x1: x0 + t.width, y, size, f: font(t.fontName), sp });
    sp = /\s$/.test(t.str);
  }
  const g = ops ? graphics(ops, OPS, vp) : { images: [], paths: [], full: false };
  return { w: vp.width, h: vp.height, items, ...g };
}

function graphics(ops, OPS, vp) {
  const images = [], paths = [], stack = []; let m = vp.transform, full = false;
  const pa = vp.width * vp.height, clip = b => ({ x0: Math.max(0, b.x0), y0: Math.max(0, b.y0), x1: Math.min(vp.width, b.x1), y1: Math.min(vp.height, b.y1) });
  const { fnArray: F, argsArray: A } = ops;
  const img = b => { b = clip(b); if (area(b) > pa * .7) full = true; else if (b.x1 - b.x0 > 18 && b.y1 - b.y0 > 18) images.push(b); };
  let pend = null;
  const paint = new Set([OPS.stroke, OPS.closeStroke, OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke, OPS.closeFillStroke, OPS.closeEOFillStroke]);
  for (let k = 0; k < F.length; k++) {
    const f = F[k], a = A[k];
    if (f === OPS.save) stack.push(m);
    else if (f === OPS.restore) m = stack.pop() || m;
    else if (f === OPS.transform) m = mul(m, a);
    else if (f === OPS.paintFormXObjectBegin) { stack.push(m); if (a && a[0]) m = mul(m, a[0]); }
    else if (f === OPS.paintFormXObjectEnd) m = stack.pop() || m;
    else if (f === OPS.paintImageXObject || f === OPS.paintInlineImageXObject || f === OPS.paintImageMaskXObject) img(boxOf(m, 0, 0, 1, 1));
    else if (f === OPS.constructPath) {
      const c = a[1]; let mm = null;
      if (c && c.length > 1) {
        // caja a partir de los operandos: válida para líneas, curvas y rectángulos
        let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, j = 0;
        const add = (x, y) => { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; };
        for (const o of a[0]) {
          if (o === OPS.rectangle) { add(c[j], c[j+1]); add(c[j] + c[j+2], c[j+1] + c[j+3]); j += 4; }
          else { const n = o === OPS.curveTo ? 6 : (o === OPS.curveTo2 || o === OPS.curveTo3) ? 4 : (o === OPS.moveTo || o === OPS.lineTo) ? 2 : 0; for (let q = 0; q < n; q += 2) add(c[j+q], c[j+q+1]); j += n; }
        }
        if (x1 >= x0) mm = [x0, y0, x1, y1];
      }
      pend = mm && { b: clip(boxOf(m, ...mm)), n: a[0].length };
    }
    else if (pend && paint.has(f)) { if (area(pend.b) < pa * .6 && pend.b.x1 >= pend.b.x0 && pend.b.y1 >= pend.b.y0) paths.push(pend); pend = null; }
    else if (f === OPS.endPath) pend = null;
  }
  return { images, paths, full };
}

// Agrupa trazos vectoriales próximos (gráficos, tablas con líneas)
function clusters(paths, W, H) {
  if (paths.length < 4) return [];
  const C = 7, cw = Math.ceil(W / C) + 1, ch = Math.ceil(H / C) + 1, grid = new Int32Array(cw * ch);
  for (const { b } of paths) for (let y = b.y0 / C | 0; y <= (b.y1 / C | 0); y++) for (let x = b.x0 / C | 0; x <= (b.x1 / C | 0); x++) grid[y * cw + x] = -1;
  let id = 0;
  for (let s = 0; s < grid.length; s++) if (grid[s] === -1) {
    id++; const q = [s]; grid[s] = id;
    while (q.length) { const p = q.pop(), px = p % cw, py = p / cw | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const x = px + dx, y = py + dy; if (x < 0 || y < 0 || x >= cw || y >= ch) continue; const n = y * cw + x; if (grid[n] === -1) { grid[n] = id; q.push(n); } } }
  }
  const out = {};
  for (const { b, n } of paths) {
    const i = grid[(b.y0 / C | 0) * cw + (b.x0 / C | 0)], o = out[i] ||= { x0: 1e9, y0: 1e9, x1: 0, y1: 0, n: 0, tall: 0, wide: 0 };
    o.x0 = Math.min(o.x0, b.x0); o.y0 = Math.min(o.y0, b.y0); o.x1 = Math.max(o.x1, b.x1); o.y1 = Math.max(o.y1, b.y1);
    o.n += Math.min(n, 12); if (b.y1 - b.y0 > 10) o.tall++; if (b.x1 - b.x0 > 10) o.wide++;
  }
  return Object.values(out).filter(o => o.n >= 7 && o.tall && o.wide && o.x1 - o.x0 > 50 && o.y1 - o.y0 > 28);
}

// ---------- 2. Estadísticas del documento ----------
// «Capítulo 3» conserva su número: solo es cabecera si se repite igual en varias páginas
const CHAP = /^\s*(cap[íi]tulo|chapter|parte|part)\s+\S+\s*$/i;
const key = s => CHAP.test(s) ? s.toLowerCase().trim() : s.toLowerCase().replace(/\d+/g, '#').replace(/\s+/g, ' ').trim();
const isNum = s => /^[\s\-–—|·.]*(p[áa]g(ina|\.)?|page)?\s*(\d{1,4}|[ivxlc]{1,7})(\s*(\/|de|of)\s*\d{1,4})?[\s\-–—|·.]*$/i.test(s);

function edgeLines(pg) {
  const rows = rowsOf(pg.items).map(r => ({ y: r[0].y, size: Math.max(...r.map(i => i.size)), s: r.map(i => i.s).join(' ') }));
  return { top: rows.slice(0, 2).filter(r => r.y < pg.h * .13), bot: rows.slice(-2).filter(r => r.y > pg.h * .87), rows };
}
export function stats(pages) {
  const sizes = {}, keys = {}; let chars = 0, textless = 0;
  for (const p of pages) {
    let c = 0;
    for (const i of p.items) { const k = Math.round(i.size * 2) / 2; sizes[k] = (sizes[k] || 0) + i.s.length; c += i.s.length; }
    chars += c; if (c < 20) textless++;
    const e = edgeLines(p);
    for (const r of new Set([...e.top.map(r => 't' + key(r.s)), ...e.bot.map(r => 'b' + key(r.s))])) keys[r] = (keys[r] || 0) + 1;
  }
  const body = +(Object.entries(sizes).sort((a, b) => b[1] - a[1])[0] || [11])[0];
  // tamaños de título ordenados de mayor a menor
  const big = Object.entries(sizes).filter(([s, n]) => +s >= body * 1.14 && n > 2).map(([s]) => +s).sort((a, b) => b - a);
  const lv = []; for (const s of big) if (!lv.length || lv[lv.length - 1] / s > 1.09) lv.push(s);
  return { body, levels: lv, rep: new Set(Object.entries(keys).filter(([k, n]) => n >= Math.max(2, Math.min(4, pages.length * .3)) && k.length > 1).map(([k]) => k)), scanned: pages.length > 0 && textless > pages.length * .6 };
}

function rowsOf(items) {
  const s = [...items].sort((a, b) => a.y - b.y || a.x0 - b.x0), rows = [];
  for (const i of s) {
    let hit = null;
    for (let k = rows.length - 1; k >= 0 && k > rows.length - 6; k--) { const r = rows[k], ref = r.big; if (Math.abs(ref.y - i.y) < Math.max(ref.size, i.size) * (Math.abs(ref.size - i.size) > ref.size * .15 ? .5 : .28)) { hit = r; break; } }
    if (hit) { hit.push(i); if (i.size > hit.big.size) hit.big = i; } else { const r = [i]; r.big = i; rows.push(r); }
  }
  rows.forEach(r => r.sort((a, b) => a.x0 - b.x0));
  return rows.sort((a, b) => a.big.y - b.big.y);
}

// ---------- 3. Página → bloques ----------
export function layout(pg, st, n) {
  const chars = pg.items.reduce((c, i) => c + i.s.length, 0);
  if (chars < 20 || (pg.full && chars < 120)) return (pg.full || pg.images.length || pg.paths.length) ? [{ t: 'fig', k: 'page', box: { x0: 0, y0: 0, x1: pg.w, y1: pg.h } }] : pg.items.length ? [{ t: 'p', r: [[pg.items.map(i => i.s).join(' '), 0]] }] : [];

  // cabeceras, pies y números de página
  const e = edgeLines(pg), drop = [];
  for (const [side, list] of [['t', e.top], ['b', e.bot]]) for (const r of list) {
    const idx = e.rows.indexOf(r), nb = e.rows[idx + (side === 't' ? 1 : -1)], gap = nb ? Math.abs(nb.y - r.y) : 99;
    const last = side === 'b' && idx === e.rows.length - 1, first = side === 't' && idx === 0;
    if (st.rep.has(side + key(r.s)) && r.s.length < 140 || isNum(r.s) && (last || first)
      || !CHAP.test(r.s) && (first || last) && gap > st.body * 2.1 && r.size <= st.body * 1.05 && r.s.length < 90 && /(^\s*\d{1,4}\s)|(\s\d{1,4}\s*$)/.test(r.s)) drop.push(r.y);
  }
  let items = pg.items.filter(i => !drop.some(y => Math.abs(y - i.y) < 1.5));

  // regiones que se conservan como imagen
  let figs = pg.images.map(b => ({ ...b, k: 'img' }));
  for (const c of clusters(pg.paths, pg.w, pg.h)) {
    const inn = items.filter(i => inside(i, c)), rows = rowsOf(inn);
    const dense = rows.length > 3 && med(rows.map(r => r.reduce((a, i) => a + i.x1 - i.x0, 0) / (c.x1 - c.x0))) > .72;
    if (!dense) figs.push({ x0: c.x0, y0: c.y0, x1: c.x1, y1: c.y1, k: 'vec' });
  }
  for (let ch = true; ch;) { ch = false; outer: for (let a = 0; a < figs.length; a++) for (let b = a + 1; b < figs.length; b++) { const p = figs[a], q = figs[b]; if (p.x0 < q.x1 + 4 && q.x0 < p.x1 + 4 && p.y0 < q.y1 + 4 && q.y0 < p.y1 + 4) { figs[a] = { x0: Math.min(p.x0, q.x0), y0: Math.min(p.y0, q.y0), x1: Math.max(p.x1, q.x1), y1: Math.max(p.y1, q.y1), k: p.k === 'img' || q.k === 'img' ? 'img' : 'vec' }; figs.splice(b, 1); ch = true; break outer; } } }
  // absorbe etiquetas cortas pegadas a un gráfico vectorial (ejes)
  for (const f of figs) if (f.k === 'vec') for (const i of items) if (!inside(i, f, 0) && i.size < st.body * .95 && i.s.length < 14 && i.x1 > f.x0 - 16 && i.x0 < f.x1 + 16 && i.y > f.y0 - 4 && i.y - i.size < f.y1 + 8) { f.x0 = Math.min(f.x0, i.x0); f.x1 = Math.max(f.x1, i.x1); f.y0 = Math.min(f.y0, i.y - i.size); f.y1 = Math.max(f.y1, i.y + i.size * .3); }
  items = items.filter(i => !figs.some(f => inside(i, f)));

  // segmentos: trozos contiguos de una línea
  const segs = [];
  for (const r of rowsOf(items)) {
    let c = null;
    for (const i of r) { const g = c ? i.x0 - c.x1 : 0; if (c && g < Math.max(c.size, i.size) * .75) { c.it.push(i); c.x1 = Math.max(c.x1, i.x1); if (i.size > c.size) { c.size = i.size; c.y = i.y; } } else segs.push(c = { x0: i.x0, x1: i.x1, y: i.y, size: i.size, it: [i] }); }
  }
  for (const f of figs) segs.push({ fig: f, x0: f.x0, x1: f.x1, y: f.y0 + 1, size: 1, it: [] });

  const out = [];
  order(segs, 0, leaf => out.push(...blocks(leaf, st, pg)));
  return out;
}

// Orden de lectura: busca un canal vertical y separa en columnas por bandas
function order(segs, depth, emit) {
  const g = depth < 3 && gutter(segs);
  if (!g) { if (segs.length) emit(segs); return; }
  const top = s => s.fig ? s.fig.y0 : s.y - s.size, cross = segs.filter(s => s.x0 < g - 1 && s.x1 > g + 1).sort((a, b) => a.y - b.y), rest = segs.filter(s => !cross.includes(s));
  let i = 0, band = [];
  const flushBand = lim => { const now = rest.filter(s => !s.done && s.y < lim); now.forEach(s => s.done = 1); const l = now.filter(s => s.x1 <= g + 1), r = now.filter(s => s.x1 > g + 1); now.forEach(s => delete s.done); for (const s of now) rest.splice(rest.indexOf(s), 1); order(l, depth + 1, emit); order(r, depth + 1, emit); };
  while (i < cross.length) {
    if (rest.some(s => s.y < top(cross[i]) + 1)) flushBand(top(cross[i]) + 1);
    band = [cross[i++]];
    while (i < cross.length && !rest.some(s => s.y < top(cross[i]) + 1)) band.push(cross[i++]);
    // líneas sueltas al mismo nivel que la banda (continuación de una línea ancha)
    for (const s of [...rest]) if (!s.fig && band.some(b => !b.fig && Math.abs(b.y - s.y) < 2)) { band.push(s); rest.splice(rest.indexOf(s), 1); }
    emit(band);
  }
  flushBand(1e9);
}
// fracción de anchura escrita por fila (los párrafos justificados llegan en varios trozos)
function cover(list, w) { const q = {}; for (const s of list) { const k = Math.round(s.y / 2); q[k] = (q[k] || 0) + s.x1 - s.x0; } return med(Object.values(q)) / w; }
function gutter(segs) {
  const t = segs.filter(s => !s.fig); if (t.length < 8) return 0;
  const X0 = Math.min(...segs.map(s => s.x0)), X1 = Math.max(...segs.map(s => s.x1)), W = X1 - X0; if (W < 160) return 0;
  let best = 0, bs = 0;
  for (let x = X0 + W * .2; x < X0 + W * .8; x += 1.5) {
    let c = 0; const l = [], r = [];
    for (const s of t) if (s.x1 <= x) l.push(s); else if (s.x0 >= x) r.push(s); else c++;
    if (l.length < 4 || r.length < 4) continue;
    const ly0 = Math.min(...l.map(s => s.y)), ly1 = Math.max(...l.map(s => s.y)), ry0 = Math.min(...r.map(s => s.y)), ry1 = Math.max(...r.map(s => s.y));
    if (Math.min(ly1, ry1) - Math.max(ly0, ry0) < 30) continue;
    const lx = Math.min(...l.map(s => s.x0)), rx = Math.max(...r.map(s => s.x1)), lr = med(l.map(s => s.x1)), rl = med(r.map(s => s.x0));
    if (Math.min(rx - rl, lr - lx) < 9 * med(t.map(s => s.size))) continue; // demasiado estrecho para ser columna de texto
    if (cover(l, x - lx) < .6 || cover(r, rx - x) < .6) continue; // celdas de tabla, no columnas
    const sc = Math.min(l.length, r.length) * 2 - c * 1.2 + Math.min(8, rl - lr) * .1;
    if (sc > bs) { bs = sc; best = x; }
  }
  return best;
}

const T = r => r.map(x => x[0]).join('');
const MARK = /^\s*([•●○◦▪■□‣∙·*–—-]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+\S/;
const END = /[.!?:;…]["'»”’)\]]*\s*$/;

function mkLine(segs) {
  segs.sort((a, b) => a.x0 - b.x0);
  const it = segs.flatMap(s => s.it).sort((a, b) => a.x0 - b.x0), n = it.reduce((c, i) => c + i.s.length, 0);
  const szs = {}; it.forEach(i => { const k = i.size.toFixed(1); szs[k] = (szs[k] || 0) + i.s.length; });
  const size = +Object.entries(szs).sort((a, b) => b[1] - a[1])[0][0], main = it.filter(i => Math.abs(i.size - size) < .3), y = main[0].y;
  const runs = []; let px = null, w = f => it.reduce((c, i) => c + (f(i) ? i.s.length : 0), 0) / n;
  for (const i of it) {
    const sup = i.size < size * .82 && y - i.y > size * .15, fl = (i.f.b ? 1 : 0) | (i.f.i ? 2 : 0) | (sup ? 4 : 0) | (i.f.mono ? 8 : 0);
    let s = i.s.replace(/\s+/g, ' ').replace(/(\s?[.·_]){5,}/g, ' … ');
    const lastR = runs[runs.length - 1];
    if (px !== null && lastR && !/\s$/.test(lastR[0]) && !/^\s/.test(s) && (i.sp && i.x0 - px > size * .08 || i.x0 - px > size * .17)) lastR[0] += ' ';
    if (lastR && lastR[1] === fl) lastR[0] += s; else runs.push([s, fl]);
    px = i.x1;
  }
  return { x0: it[0].x0, x1: Math.max(...it.map(i => i.x1)), y, size, runs, text: T(runs).trim(), bold: w(i => i.f.b) > .85, ital: w(i => i.f.i) > .85, math: w(i => i.f.math), mono: w(i => i.f.mono) > .8, n, gaps: segs.length };
}

function blocks(segs, st, pg) {
  const figs = segs.filter(s => s.fig).map(s => ({ ...s.fig, fig: 1, y: s.fig.y0 })), txt = segs.filter(s => !s.fig);
  const rows = []; for (const s of [...txt].sort((a, b) => a.y - b.y)) { const r = rows.find(q => Math.abs(q[0].y - s.y) < Math.max(s.size, q[0].size) * .3); r ? r.push(s) : rows.push([s]); }
  const X0 = txt.length ? Math.min(...txt.map(s => s.x0)) : 0, X1 = txt.length ? Math.max(...txt.map(s => s.x1)) : 0, W = X1 - X0;

  // tablas sin líneas: filas seguidas con varias celdas cortas → imagen
  const cells = r => r.length, fill = r => r.reduce((a, s) => a + s.x1 - s.x0, 0) / W, tab = r => r.length >= 3 && fill(r) < .8;
  const keep = [];
  for (let i = 0; i < rows.length;) {
    if (tab(rows[i])) {
      let j = i, last = i, c = 0;
      while (j < rows.length && (tab(rows[j]) || rows[j].length === 2 && fill(rows[j]) < .7) && (j === i || rows[j][0].y - rows[j - 1][0].y < st.body * 3.2)) { if (tab(rows[j])) { c++; last = j; } j++; }
      if (c >= 3) { const a = rows.slice(i, last + 1).flat(); figs.push({ fig: 1, k: 'vec', x0: Math.min(...a.map(s => s.x0)) - 3, x1: Math.max(...a.map(s => s.x1)) + 3, y0: rows[i][0].y - st.body * 1.1, y1: rows[last][0].y + st.body * .45, y: rows[i][0].y - st.body }); i = last + 1; continue; }
    }
    keep.push(rows[i++]);
  }
  let lines = keep.map(mkLine).filter(l => l.text);

  // fórmulas en línea propia → imagen
  const mf = []; let cur = null;
  lines = lines.filter(l => {
    const m = l.math > .28 && l.x1 - l.x0 < W * .92 && !/[a-záéíóúñ]{4,}.*\s[a-záéíóúñ]{4,}/i.test(l.text);
    if (!m) { if (cur && l.n < 14 && l.y - cur.y1 < st.body && l.x1 - l.x0 < W * .4 && !/[a-z]{4}/i.test(l.text)) { cur.y1 = l.y + l.size * .5; cur.x0 = Math.min(cur.x0, l.x0 - 4); cur.x1 = Math.max(cur.x1, l.x1 + 4); return false; } cur = null; return true; }
    if (cur && l.y - l.size - cur.y1 < st.body * 1.2) { cur.x0 = Math.min(cur.x0, l.x0 - 4); cur.x1 = Math.max(cur.x1, l.x1 + 4); cur.y1 = l.y + st.body * .7; }
    else mf.push(cur = { fig: 1, k: 'eq', x0: l.x0 - 4, x1: l.x1 + 4, y0: l.y - st.body * 1.4, y1: l.y + st.body * .7, y: l.y - st.body });
    return false;
  });
  figs.push(...mf);

  const lead = med(lines.slice(1).map((l, i) => l.y - lines[i].y).filter(d => d > 2 && d < st.body * 3)) || st.body * 1.3;
  const colR = lines.length > 4 ? [...lines].map(l => l.x1).sort((a, b) => b - a)[Math.min(2, lines.length >> 2)] : pg.w * .85;
  const colL = lines.length > 2 ? med(lines.map(l => l.x0)) : lines[0]?.x0 || 0;
  const all = [...lines, ...figs].sort((a, b) => (a.fig ? a.y0 : a.y - a.size) - (b.fig ? b.y0 : b.y - b.size));
  const out = []; let b = null, prev = null, hold = [];
  const close = () => { if (b) { b.r = trim(b.r); if (T(b.r).trim()) out.push(b); } b = null; for (const f of hold) out.push(f); hold = []; };
  for (const l of all) {
    if (l.fig) {
      const f = { t: 'fig', k: l.k, box: { x0: Math.max(0, l.x0 - 2), y0: Math.max(0, l.y0 - 2), x1: Math.min(pg.w, l.x1 + 2), y1: Math.min(pg.h, l.y1 + 2) } };
      if (b && lines.some(q => q.y > l.y0 && q.y < l.y1 && q.y > prev.y)) hold.push(f); else { close(); out.push(f); }
      continue;
    }
    const t = kind(l, st, pg);
    let nw = !b || b.t !== t.t || t.l !== b.l && t.t === 'h';
    if (!nw) {
      const gap = l.y - prev.y, same = Math.abs(l.size - prev.size) < prev.size * .12;
      if (t.t === 'h') nw = gap > l.size * 1.9 || !same;
      else if (t.t === 'code') nw = gap > lead * 2.6;
      else if (t.t === 'cap') nw = gap > lead * 1.5;
      else {
        const ends = END.test(prev.text), short = prev.x1 < colR - (colR - colL) * .13, ind = l.x0 - prev.x0;
        nw = gap > Math.max(lead * 1.38, l.size * 1.5) && !(gap < lead * 1.7 && /-$/.test(prev.text)) || !same && Math.abs(l.size - prev.size) > 1 || MARK.test(l.text) && (b.li || ends || short || ind > 3)
          || ind > l.size * .8 && ind < l.size * 5 && !b.li && prev.x0 <= colL + l.size * .5 || ends && short || / … \S*$/.test(prev.text) || l.bold !== prev.bold && short && ends;
      }
    }
    if (nw) { close(); b = { t: t.t, r: l.runs.map(r => [...r]) }; if (t.l) b.l = t.l; if ((t.t === 'p' || t.t === 'note') && MARK.test(l.text)) b.li = 1; b.x = l.x0; b.ind = l.x0 > colL + l.size * .7; }
    else if (b.t === 'code') { b.r.push(['\n' + ' '.repeat(Math.max(0, Math.round((l.x0 - b.x) / (l.size * .6)))), 8]); b.r.push(...l.runs); }
    else join(b.r, l.runs);
    b.end = l.x1 > colR - l.size * 2; prev = l;
  }
  close();
  out.forEach(o => { delete o.x; });
  return out;
}

function kind(l, st, pg) {
  if (l.mono && l.n > 2) return { t: 'code' };
  if (/^(fig(ura|ure|\.)?|tabla|table|gr[áa]fico|cuadro|ilustraci[óo]n|imagen)\s*\d+/i.test(l.text) && l.size <= st.body * 1.05) return { t: 'cap' };
  if (l.size >= st.body * 1.14 && /[\p{L}\d]/u.test(l.text) && l.n < 220) { let i = st.levels.findIndex(s => l.size >= s * .95); if (i < 0) i = st.levels.length; return { t: 'h', l: Math.min(3, i + 1) }; }
  if (l.bold && l.n < 90 && l.n > 2 && !/[.,;]$/.test(l.text) && /\p{L}{2}/u.test(l.text) && l.size >= st.body * .95 && l.gaps < 3) return { t: 'h', l: 4 };
  if (/^(Cap[íi]tulo|CAP[ÍI]TULO|Chapter|CHAPTER|Parte|PARTE|Part|PART)\s+(\d+|[IVXLC]+|[A-ZÁÉÍÓÚ][a-záéíóú]+|[A-ZÁÉÍÓÚ]+)\b/.test(l.text) && l.n < 45 && l.x1 - l.x0 < pg.w * .5 && !/[.,;]$/.test(l.text)) return { t: 'h', l: 1 };
  if (l.size <= st.body * .88 && l.y > pg.h * .55) return { t: 'note' };
  return { t: 'p' };
}

const trim = r => { r = r.filter(x => x[0]); if (r.length) { r[0][0] = r[0][0].replace(/^\s+/, ''); r[r.length - 1][0] = r[r.length - 1][0].replace(/\s+$/, ''); } return r; };
function join(a, b) {
  const l = a[a.length - 1], n = b[0]; if (!l || !n) { a.push(...b); return; }
  l[0] = l[0].replace(/\s+$/, '');
  if (/\u00ad$/.test(l[0])) l[0] = l[0].slice(0, -1);
  else if (/\p{L}[-‐]$/u.test(l[0]) && /^\s*\p{Ll}/u.test(n[0])) l[0] = l[0].slice(0, -1);
  else if (!/[-‐–—/]$/.test(l[0]) || /\s[-–—]$/.test(l[0])) l[0] += ' ';
  b.forEach((x, i) => { const y = [i ? x[0] : x[0].replace(/^\s+/, ''), x[1]], z = a[a.length - 1]; if (z[1] === y[1]) z[0] += y[0]; else a.push(y); });
}

// Une el párrafo que continúa en la columna o página siguiente
export function stitch(prev, next) {
  let i = prev.length - 1; while (i >= 0 && /fig|cap|note/.test(prev[i].t)) i--;
  let j = 0; while (j < next.length && /fig|cap/.test(next[j].t)) j++;
  const a = prev[i], b = next[j];
  if (!a || !b || a.t !== 'p' || b.t !== 'p' || b.li) return false;
  const ta = T(a.r), tb = T(b.r);
  if (a.end && a.ind && !b.ind) { join(a.r, b.r); a.end = b.end; next.splice(j, 1); return true; } // sin sangría: es continuación
  if (END.test(ta) || !(/^\p{Ll}/u.test(tb) || a.end && /^[\p{L}\d(«“"]/u.test(tb) && /[\p{Ll},]$/u.test(ta)) || !(a.end || /[-‐,]$|\p{L}$/u.test(ta))) return false;
  join(a.r, b.r); a.end = b.end; next.splice(j, 1); return true;
}
export function stitchInside(bl) { for (let k = 1; k < bl.length; k++) if (bl[k].t === 'p') { const nx = [bl[k]]; if (stitch(bl.slice(0, k), nx)) { bl.splice(k, 1); k--; } } return bl; }
export const textOf = b => b.r ? T(b.r) : '';
