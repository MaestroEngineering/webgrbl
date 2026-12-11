// ASCII DXF -> polylines in millimetres. Supports LINE, LWPOLYLINE, POLYLINE (2D),
// CIRCLE, ARC, ELLIPSE and SPLINE. Everything else is skipped and reported in warnings.

const UNITS = { 0: ['unitless', 1], 1: ['in', 25.4], 2: ['ft', 304.8], 4: ['mm', 1], 5: ['cm', 10], 6: ['m', 1000] };
const DEG = Math.PI / 180;

export function bulgeArc(p, q, bulge, stepDeg = 5) {
  const dx = q.x - p.x, dy = q.y - p.y;
  const chord = Math.hypot(dx, dy);
  if (!bulge || chord === 0) return [];
  const theta = 4 * Math.atan(bulge); // signed included angle, + = CCW
  const r = chord / (2 * Math.sin(Math.abs(theta) / 2));
  const nx = -dy / chord, ny = dx / chord; // left normal of p->q
  const d = r * Math.cos(Math.abs(theta) / 2) * Math.sign(bulge);
  const cx = (p.x + q.x) / 2 + nx * d, cy = (p.y + q.y) / 2 + ny * d;
  const a0 = Math.atan2(p.y - cy, p.x - cx);
  const steps = Math.max(2, Math.ceil(Math.abs(theta) / (stepDeg * DEG)));
  const pts = [];
  for (let k = 1; k < steps; k++) {
    const a = a0 + (theta * k) / steps;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function sampleArc(cx, cy, r, a0, a1, stepDeg = 3) {
  const steps = Math.max(2, Math.ceil(Math.abs(a1 - a0) / (stepDeg * DEG)));
  const pts = [];
  for (let k = 0; k <= steps; k++) {
    const a = a0 + ((a1 - a0) * k) / steps;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

function deBoor(k, x, t, c, p) {
  const d = [];
  for (let j = 0; j <= p; j++) d[j] = [...c[j + k - p]];
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const den = t[j + 1 + k - r] - t[j + k - p];
      const alpha = den === 0 ? 0 : (x - t[j + k - p]) / den;
      d[j] = [(1 - alpha) * d[j - 1][0] + alpha * d[j][0], (1 - alpha) * d[j - 1][1] + alpha * d[j][1]];
    }
  }
  return d[p];
}

export function sampleBSpline(degree, knots, ctrl, perSpan = 16) {
  const n = ctrl.length;
  const pts = [];
  for (let k = degree; k < n; k++) {
    const u0 = knots[k], u1 = knots[k + 1];
    if (u1 <= u0) continue;
    const last = k === n - 1 || knots[k + 1] >= knots[n];
    for (let s = 0; s <= perSpan; s++) {
      if (s === perSpan && !last) break; // next span supplies this point
      pts.push(deBoor(k, u0 + ((u1 - u0) * s) / perSpan, knots, ctrl, degree));
    }
  }
  return pts;
}

export function parseDxf(text) {
  if (/^AutoCAD Binary DXF/.test(text)) throw new Error('Binary DXF is not supported; save as ASCII DXF');
  const lines = text.split(/\r?\n/);
  const pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = parseInt(lines[i].trim(), 10);
    if (Number.isNaN(code)) throw new Error('Not a valid ASCII DXF file');
    pairs.push([code, lines[i + 1].trim()]);
  }

  let section = null, units = 0, cur = null;
  const ents = [];
  for (let i = 0; i < pairs.length; i++) {
    const [c, v] = pairs[i];
    if (c === 0 && v === 'SECTION') { section = pairs[i + 1]?.[1]; i++; continue; }
    if (c === 0 && v === 'ENDSEC') { section = null; cur = null; continue; }
    if (section === 'HEADER') {
      if (c === 9 && v === '$INSUNITS' && pairs[i + 1]?.[0] === 70) units = parseInt(pairs[i + 1][1], 10);
    } else if (section === 'ENTITIES') {
      if (c === 0) { cur = { type: v, pairs: [] }; ents.push(cur); } else cur?.pairs.push([c, v]);
    }
  }
  if (!ents.length && !pairs.some(([c, v]) => c === 0 && v === 'EOF')) throw new Error('Not a valid DXF file');

  const num = (e, code, def = 0) => { const p = e.pairs.find(([c]) => c === code); return p ? parseFloat(p[1]) : def; };
  const layerOf = (e) => e.pairs.find(([c]) => c === 8)?.[1] ?? '0';
  const warnings = [];
  const skipped = new Map();
  const paths = [];
  const add = (points, closed, layer) => { if (points.length >= 2) paths.push({ points, closed, layer }); };

  const fromVerts = (verts, closed, layer) => {
    const pts = [];
    const segs = closed ? verts.length : verts.length - 1;
    for (let i = 0; i < segs; i++) {
      const p = verts[i], q = verts[(i + 1) % verts.length];
      pts.push([p.x, p.y]);
      for (const a of bulgeArc(p, q, p.b)) pts.push(a);
    }
    if (!closed) pts.push([verts.at(-1).x, verts.at(-1).y]);
    add(pts, closed, layer);
  };

  for (let i = 0; i < ents.length; i++) {
    const e = ents[i], layer = layerOf(e);
    switch (e.type) {
      case 'LINE':
        add([[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)]], false, layer);
        break;
      case 'LWPOLYLINE': {
        const verts = [];
        for (const [c, v] of e.pairs) {
          if (c === 10) verts.push({ x: parseFloat(v), y: 0, b: 0 });
          else if (c === 20 && verts.length) verts.at(-1).y = parseFloat(v);
          else if (c === 42 && verts.length) verts.at(-1).b = parseFloat(v);
        }
        if (verts.length > 1) fromVerts(verts, (num(e, 70) & 1) === 1, layer);
        break;
      }
      case 'POLYLINE': {
        const verts = [];
        let j = i + 1;
        for (; j < ents.length && ents[j].type !== 'SEQEND'; j++) {
          if (ents[j].type === 'VERTEX') verts.push({ x: num(ents[j], 10), y: num(ents[j], 20), b: num(ents[j], 42) });
        }
        i = j;
        if ((num(e, 70) & (16 | 64)) !== 0) { skipped.set('3D POLYLINE', (skipped.get('3D POLYLINE') ?? 0) + 1); break; }
        if (verts.length > 1) fromVerts(verts, (num(e, 70) & 1) === 1, layer);
        break;
      }
      case 'CIRCLE': {
        const r = num(e, 40);
        add(sampleArc(num(e, 10), num(e, 20), r, 0, 2 * Math.PI, 3).slice(0, -1), true, layer);
        break;
      }
      case 'ARC': {
        const a0 = num(e, 50) * DEG;
        let a1 = num(e, 51) * DEG;
        if (a1 <= a0) a1 += 2 * Math.PI;
        add(sampleArc(num(e, 10), num(e, 20), num(e, 40), a0, a1), false, layer);
        break;
      }
      case 'ELLIPSE': {
        const cx = num(e, 10), cy = num(e, 20), mx = num(e, 11), my = num(e, 21), ratio = num(e, 40, 1);
        const t0 = num(e, 41, 0);
        let t1 = num(e, 42, 2 * Math.PI);
        if (t1 <= t0) t1 += 2 * Math.PI;
        const steps = Math.max(8, Math.ceil((t1 - t0) / (3 * DEG)));
        const pts = [];
        for (let k = 0; k <= steps; k++) {
          const t = t0 + ((t1 - t0) * k) / steps;
          pts.push([cx + mx * Math.cos(t) - ratio * my * Math.sin(t), cy + my * Math.cos(t) + ratio * mx * Math.sin(t)]);
        }
        const full = Math.abs(t1 - t0 - 2 * Math.PI) < 1e-6;
        add(full ? pts.slice(0, -1) : pts, full, layer);
        break;
      }
      case 'SPLINE': {
        const knots = [], ctrl = [], fit = [];
        let weights = false;
        for (const [c, v] of e.pairs) {
          const f = parseFloat(v);
          if (c === 40) knots.push(f);
          else if (c === 10) ctrl.push([f, 0]);
          else if (c === 20 && ctrl.length) ctrl.at(-1)[1] = f;
          else if (c === 11) fit.push([f, 0]);
          else if (c === 21 && fit.length) fit.at(-1)[1] = f;
          else if (c === 41 && Math.abs(f - 1) > 1e-9) weights = true;
        }
        const degree = num(e, 71, 3);
        const closed = (num(e, 70) & 1) === 1;
        if (ctrl.length > degree && knots.length === ctrl.length + degree + 1) {
          if (weights) warnings.push('Rational spline approximated (weights ignored)');
          add(sampleBSpline(degree, knots, ctrl), closed, layer);
        } else if (fit.length > 1) {
          add(fit, closed, layer);
        } else skipped.set('SPLINE', (skipped.get('SPLINE') ?? 0) + 1);
        break;
      }
      case 'VERTEX': case 'SEQEND': break;
      default:
        skipped.set(e.type, (skipped.get(e.type) ?? 0) + 1);
    }
  }

  for (const [type, n] of skipped) {
    warnings.push(type === 'TEXT' || type === 'MTEXT'
      ? `${n}× ${type} skipped; convert text to curves/outlines before export`
      : `${n}× ${type} skipped (not supported)`);
  }

  const [unitName, mmPerUnit] = UNITS[units] ?? ['unitless', 1];
  if (units === 0) warnings.push('File has no unit information; assuming millimetres');
  const k = mmPerUnit;
  const scaled = paths.map((p) => ({ ...p, points: p.points.map(([x, y]) => [x * k, y * k]) }));
  return { paths: scaled, units: unitName, warnings };
}
