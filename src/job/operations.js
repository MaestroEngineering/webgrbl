// Laser operations: each takes one colour/DXF layer and burns it as cut, score or fill.

export const MODES = { fill: 'Engrave (fill)', score: 'Score (line)', cut: 'Cut (line)' };
export const MODE_ORDER = { fill: 0, score: 1, cut: 2 }; // engrave first, cut last so parts don't move

let seq = 1;
export const newOp = (o = {}) => ({ id: seq++, name: 'Operation', mode: 'score', layer: null, power: 200, speed: 100, passes: 1, interval: 0.1, enabled: true, ...o });

export function defaultOps() {
  return [
    newOp({ name: 'Engrave', mode: 'fill', power: 1000, speed: 100, passes: 1, interval: 0.1 }),
    newOp({ name: 'Score', mode: 'score', power: 200, speed: 100, passes: 1 }),
    newOp({ name: 'Cut', mode: 'cut', power: 1000, speed: 100, passes: 3 }),
  ];
}

/** Guess what a layer is for from its name or colour: 'cut' | 'fill' | 'score' | null. */
export function guessMode(layer) {
  const s = String(layer).toLowerCase();
  if (/cut/.test(s)) return 'cut';
  if (/engrav|fill|raster/.test(s)) return 'fill';
  if (/score|mark|scribe/.test(s)) return 'score';
  const named = { red: 'cut', blue: 'score', gray: 'fill', grey: 'fill', black: 'fill' };
  if (named[s]) return named[s];
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/.exec(s);
  if (!m) return null;
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => parseInt(v, 16));
  if (r >= 150 && g <= 110 && b <= 110) return 'cut';
  if (b >= 150 && r <= 110 && g <= 140) return 'score'; // blue: line engraving
  if (Math.max(r, g, b) - Math.min(r, g, b) <= 24 && (r + g + b) / 3 <= 215) return 'fill'; // grey/black: engrave fill
  return null;
}

/** Fill in unassigned operations with layers whose name/colour suggests the same mode. */
export function suggestLayers(layers, ops) {
  const taken = new Set(ops.map((o) => o.layer).filter(Boolean));
  return ops.map((op) => {
    if (op.layer) return op;
    const cand = layers.find((l) => !taken.has(l) && guessMode(l) === op.mode);
    if (!cand) return op;
    taken.add(cand);
    return { ...op, layer: cand };
  });
}

/** Human-readable problems with one operation's settings. */
export function opWarnings(op, { maxRate = 10000, sMax = 1000 } = {}) {
  const w = [];
  const feed = op.speed * 60;
  if (feed > maxRate) w.push(`Speed ${op.speed} mm/s is above the machine limit of ${(maxRate / 60).toFixed(0)} mm/s ($110); it will be capped`);
  if (op.power > sMax) w.push(`Power S${op.power} is above the maximum S${sMax} ($30); it will be capped`);
  if (op.power <= 0) w.push('Power is 0: this will not mark the material');
  if (!(op.speed > 0)) w.push('Speed must be above 0');
  return w;
}

export function loadOps(storage = globalThis.localStorage) {
  try {
    const raw = JSON.parse(storage.getItem('webgrbl.ops.v1'));
    if (Array.isArray(raw) && raw.length) return raw.map((o) => newOp(o));
  } catch { /* no saved ops */ }
  return defaultOps();
}
export function saveOps(ops, storage = globalThis.localStorage) {
  try { storage.setItem('webgrbl.ops.v1', JSON.stringify(ops.map(({ id, ...rest }) => rest))); } catch { /* storage unavailable */ }
}
