// SVG -> polylines in millimetres (Y up). Pure logic over a simple element tree
// ({ tag, attrs, children }) so it is testable without a DOM; parseSvg() adapts
// the browser's DOMParser to that tree.
//
// Supported: path, rect (incl. rounded), circle, ellipse, line, polyline, polygon,
// g/a/svg groups, transform, use, viewBox + width/height units.
// Not supported (reported): text, image, CSS <style>, clip paths, gradients.

const PX_MM = 25.4 / 96;
const UNIT_MM = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: PX_MM, '': PX_MM };

export const IDENTITY = [1, 0, 0, 1, 0, 0];
// x' = a x + c y + e ; y' = b x + d y + f ; mul(A, B) applies B first, then A.
export const mul = (A, B) => [
  A[0] * B[0] + A[2] * B[1], A[1] * B[0] + A[3] * B[1],
  A[0] * B[2] + A[2] * B[3], A[1] * B[2] + A[3] * B[3],
  A[0] * B[4] + A[2] * B[5] + A[4], A[1] * B[4] + A[3] * B[5] + A[5],
];
export const apply = (m, [x, y]) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

export function parseTransform(str = '') {
  let m = IDENTITY;
  const re = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
  for (let t; (t = re.exec(str));) {
    const a = (t[2].match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);
    let T;
    const rad = (deg) => (deg * Math.PI) / 180;
    switch (t[1]) {
      case 'matrix': T = a.length === 6 ? a : IDENTITY; break;
      case 'translate': T = [1, 0, 0, 1, a[0] ?? 0, a[1] ?? 0]; break;
      case 'scale': T = [a[0] ?? 1, 0, 0, a[1] ?? a[0] ?? 1, 0, 0]; break;
      case 'rotate': {
        const c = Math.cos(rad(a[0] ?? 0)), s = Math.sin(rad(a[0] ?? 0));
        T = [c, s, -s, c, 0, 0];
        if (a.length === 3) T = mul(mul([1, 0, 0, 1, a[1], a[2]], T), [1, 0, 0, 1, -a[1], -a[2]]);
        break;
      }
      case 'skewX': T = [1, 0, Math.tan(rad(a[0] ?? 0)), 1, 0, 0]; break;
      case 'skewY': T = [1, Math.tan(rad(a[0] ?? 0)), 0, 1, 0, 0]; break;
    }
    m = mul(m, T);
  }
  return m;
}

const ARITY = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };
const NUM = /[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/y;

/** Tokenise path data into [{cmd, args}] (handles compact numbers and arc flags). */
export function parsePathData(d) {
  const out = [];
  let i = 0, cmd = null;
  const n = d.length;
  const skip = () => { while (i < n && /[\s,]/.test(d[i])) i++; };
  const readNum = () => { skip(); NUM.lastIndex = i; const m = NUM.exec(d); if (!m) return null; i = NUM.lastIndex; return parseFloat(m[0]); };
  const readFlag = () => { skip(); const c = d[i]; if (c === '0' || c === '1') { i++; return +c; } return null; };
  for (;;) {
    skip();
    if (i >= n) break;
    const c = d[i];
    if (/[A-Za-z]/.test(c)) {
      if (!(c.toUpperCase() in ARITY)) throw new Error(`Unknown path command "${c}"`);
      cmd = c; i++;
      if (cmd === 'Z' || cmd === 'z') { out.push({ cmd, args: [] }); continue; }
    } else if (cmd === null || cmd === 'Z' || cmd === 'z') throw new Error('Malformed path data');
    const up = cmd.toUpperCase(), args = [];
    for (let k = 0; k < ARITY[up]; k++) {
      const v = up === 'A' && (k === 3 || k === 4) ? readFlag() : readNum();
      if (v === null) throw new Error('Malformed path data');
      args.push(v);
    }
    out.push({ cmd, args });
    if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
  }
  return out;
}

/** SVG arc (endpoint form) -> cubic Bezier segments [[x1,y1,x2,y2,x,y], ...]. */
export function arcToCubics(x1, y1, rx, ry, phiDeg, fa, fs, x2, y2) {
  if (x1 === x2 && y1 === y2) return [];
  rx = Math.abs(rx); ry = Math.abs(ry);
  if (rx === 0 || ry === 0) return null; // caller draws a straight line
  const phi = (phiDeg * Math.PI) / 180, cosP = Math.cos(phi), sinP = Math.sin(phi);
  const dx = (x1 - x2) / 2, dy = (y1 - y2) / 2;
  const x1p = cosP * dx + sinP * dy, y1p = -sinP * dx + cosP * dy;
  const lam = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry);
  if (lam > 1) { const s = Math.sqrt(lam); rx *= s; ry *= s; }
  const num = rx * rx * ry * ry - rx * rx * y1p * y1p - ry * ry * x1p * x1p;
  const den = rx * rx * y1p * y1p + ry * ry * x1p * x1p;
  let co = Math.sqrt(Math.max(0, num / den));
  if (fa === fs) co = -co;
  const cxp = (co * rx * y1p) / ry, cyp = (-co * ry * x1p) / rx;
  const cx = cosP * cxp - sinP * cyp + (x1 + x2) / 2, cy = sinP * cxp + cosP * cyp + (y1 + y2) / 2;
  const th1 = Math.atan2((y1p - cyp) / ry, (x1p - cxp) / rx);
  const ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry, vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry;
  let dth = Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  if (!fs && dth > 0) dth -= 2 * Math.PI; else if (fs && dth < 0) dth += 2 * Math.PI;
  const segs = Math.max(1, Math.ceil(Math.abs(dth) / (Math.PI / 2) - 1e-9));
  const delta = dth / segs, t = (4 / 3) * Math.tan(delta / 4);
  const map = (u, v) => [cx + cosP * rx * u - sinP * ry * v, cy + sinP * rx * u + cosP * ry * v];
  const out = [];
  for (let i = 0; i < segs; i++) {
    const a1 = th1 + i * delta, a2 = a1 + delta;
    out.push([
      ...map(Math.cos(a1) - t * Math.sin(a1), Math.sin(a1) + t * Math.cos(a1)),
      ...map(Math.cos(a2) + t * Math.sin(a2), Math.sin(a2) - t * Math.cos(a2)),
      ...map(Math.cos(a2), Math.sin(a2)),
    ]);
  }
  return out;
}

/** Path data -> subpaths of absolute segments: ['L',x,y] | ['C',x1,y1,x2,y2,x,y], with closed flag. */
export function pathToSubpaths(d) {
  const subs = [];
  let cur = null, x = 0, y = 0, sx = 0, sy = 0, lastC = null, lastQ = null;
  const begin = () => { cur = { start: [x, y], segs: [], closed: false }; subs.push(cur); sx = x; sy = y; };
  for (const { cmd, args } of parsePathData(d)) {
    const rel = cmd === cmd.toLowerCase(), up = cmd.toUpperCase();
    const ox = rel ? x : 0, oy = rel ? y : 0;
    let nextC = null, nextQ = null;
    if (up === 'M') { x = ox + args[0]; y = oy + args[1]; begin(); }
    else if (up === 'Z') { if (cur) { cur.closed = true; x = sx; y = sy; cur = null; } }
    else {
      if (!cur) begin();
      if (up === 'L') { x = ox + args[0]; y = oy + args[1]; cur.segs.push(['L', x, y]); }
      else if (up === 'H') { x = ox + args[0]; cur.segs.push(['L', x, y]); }
      else if (up === 'V') { y = oy + args[0]; cur.segs.push(['L', x, y]); }
      else if (up === 'C') {
        const [x1, y1, x2, y2, ex, ey] = [ox + args[0], oy + args[1], ox + args[2], oy + args[3], ox + args[4], oy + args[5]];
        cur.segs.push(['C', x1, y1, x2, y2, ex, ey]); nextC = [x2, y2]; x = ex; y = ey;
      } else if (up === 'S') {
        const c1 = lastC ? [2 * x - lastC[0], 2 * y - lastC[1]] : [x, y];
        const [x2, y2, ex, ey] = [ox + args[0], oy + args[1], ox + args[2], oy + args[3]];
        cur.segs.push(['C', c1[0], c1[1], x2, y2, ex, ey]); nextC = [x2, y2]; x = ex; y = ey;
      } else if (up === 'Q' || up === 'T') {
        let qx, qy, ex, ey;
        if (up === 'Q') { qx = ox + args[0]; qy = oy + args[1]; ex = ox + args[2]; ey = oy + args[3]; }
        else { [qx, qy] = lastQ ? [2 * x - lastQ[0], 2 * y - lastQ[1]] : [x, y]; ex = ox + args[0]; ey = oy + args[1]; }
        cur.segs.push(['C', x + (2 / 3) * (qx - x), y + (2 / 3) * (qy - y), ex + (2 / 3) * (qx - ex), ey + (2 / 3) * (qy - ey), ex, ey]);
        nextQ = [qx, qy]; x = ex; y = ey;
      } else if (up === 'A') {
        const ex = ox + args[5], ey = oy + args[6];
        const cubics = arcToCubics(x, y, args[0], args[1], args[2], args[3], args[4], ex, ey);
        if (cubics === null) cur.segs.push(['L', ex, ey]);
        else for (const c of cubics) cur.segs.push(['C', ...c]);
        x = ex; y = ey;
      }
    }
    lastC = nextC; lastQ = nextQ;
  }
  return subs.filter((s) => s.segs.length);
}

/** Flatten subpaths through matrix m into point lists in the target space (mm). */
export function flattenSubpaths(subs, m, maxSegLen = 0.3) {
  return subs.map((s) => {
    let p0 = apply(m, s.start);
    const pts = [p0];
    for (const seg of s.segs) {
      if (seg[0] === 'L') { p0 = apply(m, [seg[1], seg[2]]); pts.push(p0); continue; }
      const c1 = apply(m, [seg[1], seg[2]]), c2 = apply(m, [seg[3], seg[4]]), p3 = apply(m, [seg[5], seg[6]]);
      const len = Math.hypot(c1[0] - p0[0], c1[1] - p0[1]) + Math.hypot(c2[0] - c1[0], c2[1] - c1[1]) + Math.hypot(p3[0] - c2[0], p3[1] - c2[1]);
      const n = Math.min(80, Math.max(4, Math.ceil(len / maxSegLen)));
      for (let k = 1; k <= n; k++) {
        const t = k / n, u = 1 - t;
        pts.push([
          u * u * u * p0[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t * t * t * p3[0],
          u * u * u * p0[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t * t * t * p3[1],
        ]);
      }
      p0 = p3;
    }
    let points = pts, closed = s.closed;
    if (closed && points.length > 2) {
      const a = points[0], b = points.at(-1);
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-6) points = points.slice(0, -1);
    }
    return { points, closed };
  });
}

// --- shapes -> path data ------------------------------------------------------
const f = (v, def = 0) => { const n = parseFloat(v); return Number.isFinite(n) ? n : def; };

export function shapeToPathData(tag, a) {
  switch (tag) {
    case 'path': return a.d ?? '';
    case 'rect': {
      const x = f(a.x), y = f(a.y), w = f(a.width), h = f(a.height);
      if (w <= 0 || h <= 0) return '';
      let rx = a.rx !== undefined ? f(a.rx) : undefined, ry = a.ry !== undefined ? f(a.ry) : undefined;
      if (rx === undefined && ry === undefined) return `M${x} ${y}H${x + w}V${y + h}H${x}Z`;
      rx = Math.min(rx ?? ry, w / 2); ry = Math.min(ry ?? rx, h / 2);
      return `M${x + rx} ${y}H${x + w - rx}A${rx} ${ry} 0 0 1 ${x + w} ${y + ry}V${y + h - ry}A${rx} ${ry} 0 0 1 ${x + w - rx} ${y + h}H${x + rx}A${rx} ${ry} 0 0 1 ${x} ${y + h - ry}V${y + ry}A${rx} ${ry} 0 0 1 ${x + rx} ${y}Z`;
    }
    case 'circle': case 'ellipse': {
      const cx = f(a.cx), cy = f(a.cy);
      const rx = tag === 'circle' ? f(a.r) : f(a.rx), ry = tag === 'circle' ? f(a.r) : f(a.ry);
      if (rx <= 0 || ry <= 0) return '';
      return `M${cx + rx} ${cy}A${rx} ${ry} 0 1 0 ${cx - rx} ${cy}A${rx} ${ry} 0 1 0 ${cx + rx} ${cy}Z`;
    }
    case 'line': return `M${f(a.x1)} ${f(a.y1)}L${f(a.x2)} ${f(a.y2)}`;
    case 'polyline': case 'polygon': {
      const nums = (a.points ?? '').match(/[-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?/g)?.map(Number) ?? [];
      if (nums.length < 4) return '';
      let d = `M${nums[0]} ${nums[1]}`;
      for (let i = 2; i + 1 < nums.length; i += 2) d += `L${nums[i]} ${nums[i + 1]}`;
      return d + (tag === 'polygon' ? 'Z' : '');
    }
  }
  return '';
}

// --- units ---------------------------------------------------------------------
export function parseLength(s) {
  const m = /^\s*([-+]?(?:\d*\.\d+|\d+\.?)(?:[eE][-+]?\d+)?)\s*(mm|cm|in|pt|pc|px|%)?\s*$/.exec(s ?? '');
  if (!m || m[2] === '%') return null;
  return parseFloat(m[1]) * UNIT_MM[m[2] ?? ''];
}

function normColor(c) {
  c = c.trim().toLowerCase();
  let m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(c);
  if (m) return `#${m[1]}${m[1]}${m[2]}${m[2]}${m[3]}${m[3]}`;
  m = /^rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)$/.exec(c);
  if (m) return '#' + [m[1], m[2], m[3]].map((v) => Math.min(255, +v).toString(16).padStart(2, '0')).join('');
  return c;
}

const SKIP = new Set(['defs', 'clippath', 'mask', 'pattern', 'symbol', 'marker', 'metadata', 'title', 'desc', 'script', 'filter', 'lineargradient', 'radialgradient', 'namedview']);
const SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polyline', 'polygon']);

function styleDecls(str = '') {
  const out = {};
  for (const part of str.split(';')) { const i = part.indexOf(':'); if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim(); }
  return out;
}

/** Convert an element tree into paths (mm, Y up). */
export function importSvgTree(root) {
  const warnings = [];
  const skipped = new Map();
  const bump = (k) => skipped.set(k, (skipped.get(k) ?? 0) + 1);
  const ids = new Map();
  (function idx(n) { if (n.attrs.id) ids.set(n.attrs.id, n); n.children.forEach(idx); })(root);

  // root size: user units -> mm
  const a = root.attrs;
  let s = PX_MM, note = 'no size information; assuming 96 dpi pixels';
  let vb = a.viewBox ? a.viewBox.trim().split(/[\s,]+/).map(Number) : null;
  if (vb && (vb.length !== 4 || vb.some((n) => !Number.isFinite(n)) || vb[2] <= 0 || vb[3] <= 0)) vb = null;
  const wMm = parseLength(a.width), hMm = parseLength(a.height);
  if (vb && wMm && hMm) { s = Math.min(wMm / vb[2], hMm / vb[3]); note = `scaled from viewBox to ${wMm.toFixed(1)} × ${hMm.toFixed(1)} mm`; }
  else if (vb && wMm) { s = wMm / vb[2]; note = `scaled to width ${wMm.toFixed(1)} mm`; }
  else if (vb && hMm) { s = hMm / vb[3]; note = `scaled to height ${hMm.toFixed(1)} mm`; }
  else if (wMm || hMm) note = 'size attributes without a viewBox; using 96 dpi pixels';
  const rootM = mul([s, 0, 0, -s, 0, 0], [1, 0, 0, 1, vb ? -vb[0] : 0, vb ? -vb[1] : 0]);

  const paths = [];
  let hasStyleSheet = false;

  function walk(node, ctm, inherited, depth) {
    const tag = node.tag;
    if (depth > 40) return;
    if (tag === 'style') { hasStyleSheet = true; return; }
    if (SKIP.has(tag)) return;
    const decl = styleDecls(node.attrs.style);
    const st = { ...inherited };
    for (const k of ['stroke', 'fill', 'display']) { const v = decl[k] ?? node.attrs[k]; if (v !== undefined) st[k] = v.trim(); }
    if (st.display === 'none' || (decl.visibility ?? node.attrs.visibility) === 'hidden') return;
    const m = tag === 'svg' && node === root ? ctm : mul(ctm, parseTransform(node.attrs.transform));

    if (SHAPES.has(tag)) {
      const stroke = st.stroke ?? 'none', fill = st.fill ?? '#000000';
      const col = stroke !== 'none' && !stroke.startsWith('url(') ? stroke : fill !== 'none' && !fill.startsWith('url(') ? fill : null;
      if (col === null) { bump(`${tag} with no visible stroke or fill`); return; }
      let subs;
      try { subs = pathToSubpaths(shapeToPathData(tag, node.attrs)); } catch (e) { warnings.push(`Skipped a ${tag}: ${e.message}`); return; }
      for (const sp of flattenSubpaths(subs, m)) if (sp.points.length >= 2) paths.push({ ...sp, layer: normColor(col) });
      return;
    }
    if (tag === 'use') {
      const href = (node.attrs.href ?? node.attrs['xlink:href'] ?? '').replace(/^#/, '');
      const target = ids.get(href);
      if (!target) { bump('use (missing target)'); return; }
      const um = mul(m, [1, 0, 0, 1, f(node.attrs.x), f(node.attrs.y)]);
      walk(target, um, st, depth + 1);
      return;
    }
    if (tag === 'text' || tag === 'tspan' || tag === 'textpath') { bump('text'); return; }
    if (tag === 'image') { bump('image'); return; }
    for (const c of node.children) walk(c, m, st, depth + 1);
  }
  walk(root, rootM, {}, 0);

  for (const [k, n] of skipped) {
    warnings.push(k === 'text' ? `${n}× text skipped; convert text to paths (Inkscape: Path ▸ Object to Path)` : `${n}× ${k} skipped`);
  }
  if (hasStyleSheet) warnings.push('CSS <style> rules are ignored; colours set by classes will be missed');
  return { paths, warnings, note };
}

/** Browser entry point: text -> import result, using DOMParser. */
export function parseSvg(text, DOMParserImpl = globalThis.DOMParser) {
  const doc = new DOMParserImpl().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror')) throw new Error('Not a valid SVG file');
  const toTree = (el) => ({
    tag: el.localName.toLowerCase(),
    attrs: Object.fromEntries([...el.attributes].map((at) => [at.name, at.value])),
    children: [...el.children].map(toTree),
  });
  const root = toTree(doc.documentElement);
  if (root.tag !== 'svg') throw new Error('Not an SVG file');
  return importSvgTree(root);
}
