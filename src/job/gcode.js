// Job generation: operations + scene objects -> GRBL laser G-code (M4 dynamic power),
// a toolpath preview and a time estimate. Scene coordinates are work coordinates (mm).

import { toScene } from '../canvas/scene.js';
import { MODE_ORDER } from './operations.js';

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const n3 = (v) => String(+v.toFixed(3));

export function pointInPolygon([x, y], pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

const bbox = (pts) => {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return { x0, y0, x1, y1 };
};

/** Seconds to travel L mm at feed v (mm/min) with acceleration a (mm/s²), starting and ending at rest. */
export function moveSeconds(L, feed, accel) {
  if (L <= 0) return 0;
  const v = feed / 60;
  return L >= (v * v) / accel ? L / v + v / accel : 2 * Math.sqrt(L / accel);
}

/**
 * Order paths for cutting: nested (inner) closed paths first so parts don't drop,
 * then nearest-neighbour from the current position. Open paths may be reversed;
 * closed paths are rotated to start at the vertex nearest the current position.
 */
export function orderPaths(paths, start, nested) {
  const items = paths.map((p) => ({ p, depth: 0, box: bbox(p.points) }));
  if (nested) {
    const closed = items.filter((i) => i.p.closed);
    for (const a of closed) {
      for (const b of closed) {
        if (a === b) continue;
        const [x, y] = a.p.points[0];
        if (x < b.box.x0 || x > b.box.x1 || y < b.box.y0 || y > b.box.y1) continue;
        if (pointInPolygon(a.p.points[0], b.p.points)) a.depth++;
      }
    }
  }
  const depths = [...new Set(items.map((i) => i.depth))].sort((a, b) => b - a);
  const out = [];
  let pos = start;
  for (const d of depths) {
    const rest = items.filter((i) => i.depth === d);
    while (rest.length) {
      let best = 0, bestD = Infinity, rev = false;
      rest.forEach((it, k) => {
        const pts = it.p.points;
        const ds = dist(pos, pts[0]);
        if (ds < bestD) { bestD = ds; best = k; rev = false; }
        if (!it.p.closed) { const de = dist(pos, pts.at(-1)); if (de < bestD) { bestD = de; best = k; rev = true; } }
      });
      const { p } = rest.splice(best, 1)[0];
      let pts = p.points;
      if (p.closed) {
        let k0 = 0, kd = Infinity;
        pts.forEach((pt, k) => { const dd = dist(pos, pt); if (dd < kd) { kd = dd; k0 = k; } });
        pts = [...pts.slice(k0), ...pts.slice(0, k0)];
        out.push({ points: pts, closed: true });
        pos = pts[0];
      } else {
        pts = rev ? [...pts].reverse() : pts;
        out.push({ points: pts, closed: false });
        pos = pts.at(-1);
      }
    }
  }
  return out;
}

/** Horizontal scanline fill (even-odd) of closed paths. Returns [{y, segs:[[x0,x1],...]}]. */
export function hatch(closedPaths, interval) {
  const all = closedPaths.flatMap((p) => p.points);
  if (!all.length) return [];
  const b = bbox(all);
  const y0 = b.y0 + interval / 2;
  const nLines = Math.max(0, Math.floor((b.y1 - y0) / interval) + 1);
  const buckets = Array.from({ length: nLines }, () => []);
  for (const p of closedPaths) {
    const pts = p.points;
    for (let k = 0; k < pts.length; k++) {
      const a = pts[k], c = pts[(k + 1) % pts.length];
      if (a[1] === c[1]) continue;
      const [lo, hi] = a[1] < c[1] ? [a, c] : [c, a];
      const i0 = Math.max(0, Math.ceil((lo[1] - y0) / interval));
      const i1 = Math.min(nLines - 1, Math.ceil((hi[1] - y0) / interval) - 1);
      for (let i = i0; i <= i1; i++) {
        const y = y0 + i * interval;
        buckets[i].push(lo[0] + ((y - lo[1]) * (hi[0] - lo[0])) / (hi[1] - lo[1]));
      }
    }
  }
  return buckets.map((xs, i) => {
    xs.sort((a, c) => a - c);
    const segs = [];
    for (let k = 0; k + 1 < xs.length; k += 2) if (xs[k + 1] - xs[k] > 1e-6) segs.push([xs[k], xs[k + 1]]);
    return { y: y0 + i * interval, segs };
  }).filter((l) => l.segs.length);
}

/**
 * @param {object} p
 * @param {Array} p.objects scene objects (vector ones are used)
 * @param {Array} p.ops operations
 * @param {{x:number,y:number}} p.bed
 * @param {[number,number]} p.origin bed lower-left in work coordinates
 */
export function generateJob({ objects, ops, bed, origin = [0, 0], maxRate = 10000, sMax = 1000, accel = 500, returnToOrigin = true }) {
  const warnings = [];
  const layerPaths = new Map();
  for (const o of objects) {
    if (o.kind !== 'vector') continue;
    for (const p of o.paths) {
      const pts = p.points.map((pt) => toScene(o, pt));
      if (pts.length < 2) continue;
      if (!layerPaths.has(p.layer)) layerPaths.set(p.layer, []);
      layerPaths.get(p.layer).push({ points: pts, closed: p.closed, obj: o.name });
    }
  }

  const active = [];
  for (const op of ops) {
    if (!op.enabled) continue;
    if (op.layer == null) { warnings.push(`"${op.name}" has no layer assigned`); continue; }
    if (!layerPaths.has(op.layer)) { warnings.push(`"${op.name}": layer ${op.layer} is not in the scene`); continue; }
    active.push(op);
  }
  active.sort((a, b) => MODE_ORDER[a.mode] - MODE_ORDER[b.mode]);

  const tol = 0.01;
  for (const op of active) {
    for (const p of layerPaths.get(op.layer)) {
      for (const [x, y] of p.points) {
        if (x < origin[0] - tol || x > origin[0] + bed.x + tol || y < origin[1] - tol || y > origin[1] + bed.y + tol) {
          throw new Error(`"${p.obj}" (layer ${op.layer}) extends beyond the bed`);
        }
      }
    }
  }

  const lines = ['; WebGRBL job', 'G21', 'G90', 'M5'];
  const preview = { burn: [], travel: [] };
  let cur = [0, 0], feedSet = null, sSet = null, time = 0;
  const g0 = (x, y) => {
    const d = dist(cur, [x, y]);
    if (d < 1e-6) return;
    lines.push(`G0 X${n3(x)} Y${n3(y)}`);
    preview.travel.push([cur[0], cur[1], x, y]);
    time += moveSeconds(d, maxRate, accel);
    cur = [x, y];
  };
  const burn = (points, feed, s, mode) => {
    const pts = [cur];
    let len = 0;
    for (let i = 1; i < points.length; i++) {
      const [x, y] = points[i];
      const d = dist(cur, [x, y]);
      if (d < 1e-6) continue;
      let w = `G1 X${n3(x)} Y${n3(y)}`;
      if (feedSet !== feed) { w += ` F${feed}`; feedSet = feed; }
      if (sSet !== s) { w += ` S${s}`; sSet = s; }
      lines.push(w);
      len += d; cur = [x, y]; pts.push(cur);
    }
    if (len > 0) { time += moveSeconds(len, feed, accel); preview.burn.push({ mode, pts }); }
  };

  const opStats = [];
  for (const op of active) {
    const s = Math.max(0, Math.min(sMax, Math.round(op.power)));
    const requested = Math.round(op.speed * 60);
    const feed = Math.max(1, Math.min(requested, maxRate));
    if (requested > maxRate) warnings.push(`"${op.name}": speed capped to ${(maxRate / 60).toFixed(0)} mm/s (machine limit)`);
    if (s <= 0) warnings.push(`"${op.name}": power is 0, nothing will be marked`);
    const passes = Math.max(1, Math.round(op.passes) || 1);
    const paths = layerPaths.get(op.layer);
    const t0 = time, l0 = lines.length;
    lines.push(`; ${op.name}: ${op.mode} layer ${op.layer}, S${s}, F${feed}, ${passes} pass${passes > 1 ? 'es' : ''}`, 'M4 S0');
    sSet = 0;

    if (op.mode === 'fill') {
      const closed = paths.filter((p) => p.closed);
      const skippedOpen = paths.length - closed.length;
      if (skippedOpen) warnings.push(`"${op.name}": ${skippedOpen} open path${skippedOpen > 1 ? 's' : ''} ignored (fill needs closed shapes)`);
      const interval = Math.max(0.02, op.interval || 0.1);
      const scan = hatch(closed, interval);
      if (scan.length > 60000) throw new Error(`"${op.name}": fill would need ${scan.length} lines; increase the line interval`);
      for (let pass = 0; pass < passes; pass++) {
        scan.forEach((line, i) => {
          const segs = i % 2 === 0 ? line.segs : [...line.segs].reverse().map(([a, b]) => [b, a]);
          for (const [a, b] of segs) { g0(a, line.y); burn([[a, line.y], [b, line.y]], feed, s, 'fill'); }
        });
      }
    } else {
      for (let pass = 0; pass < passes; pass++) {
        for (const p of orderPaths(paths, cur, op.mode === 'cut')) {
          g0(...p.points[0]);
          burn(p.closed ? [...p.points, p.points[0]] : p.points, feed, s, op.mode);
        }
      }
    }
    opStats.push({ name: op.name, mode: op.mode, layer: op.layer, paths: paths.length, seconds: time - t0, lines: lines.length - l0 });
  }

  lines.push('M5');
  if (returnToOrigin) g0(0, 0);
  return { lines, preview, warnings, stats: { estSeconds: time, lineCount: lines.length, ops: opStats } };
}
