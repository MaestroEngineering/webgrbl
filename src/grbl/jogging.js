// Pure jog helpers. Machine coordinates: origin at the home corner (front-left),
// positive space, bed size from $130/$131. Soft limits are off in the firmware,
// so the app keeps every jog inside the bed itself.

export const DEFAULT_BED = { x: 400, y: 415 };
export const EDGE_MARGIN = 1; // mm kept clear of each end (also keeps off the home switch)

const IDX = { x: 0, y: 1 };

/**
 * True if the reported machine position lies inside the bed (0..bed). If the
 * firmware reports positions in some other range (e.g. negative space), the
 * bed limits here are meaningless and jogging must be refused, not guessed.
 */
export function inBed(pos, bed = DEFAULT_BED, tol = 1) {
  return pos[0] >= -tol && pos[0] <= bed.x + tol && pos[1] >= -tol && pos[1] <= bed.y + tol;
}

/** Distance available from pos (machine coords) in direction sign (+1/-1) on axis. */
export function edgeDistance(pos, axis, sign, bed = DEFAULT_BED) {
  const p = pos[IDX[axis]];
  const d = sign > 0 ? bed[axis] - p : p;
  return Math.max(0, d - EDGE_MARGIN);
}

/** Clamp a relative step {x, y} so it stays inside the bed. Axes with no room are dropped. */
export function clampJogStep(pos, step, bed = DEFAULT_BED) {
  const out = {};
  for (const axis of ['x', 'y']) {
    const v = step[axis];
    if (!v) continue;
    const sign = Math.sign(v);
    const d = Math.min(Math.abs(v), edgeDistance(pos, axis, sign, bed));
    if (d >= 0.001) out[axis] = sign * d;
  }
  return out;
}

// Keyed by KeyboardEvent.code (physical key), so Shift and non-QWERTY layouts don't matter.
export const KEY_JOGS = {
  ArrowRight: { axis: 'x', sign: 1 },
  ArrowLeft: { axis: 'x', sign: -1 },
  ArrowUp: { axis: 'y', sign: 1 },
  ArrowDown: { axis: 'y', sign: -1 },
  KeyD: { axis: 'x', sign: 1 },
  KeyA: { axis: 'x', sign: -1 },
  KeyW: { axis: 'y', sign: 1 },
  KeyS: { axis: 'y', sign: -1 },
};

/** Feed for a keyboard jog: Shift = rapid, otherwise slow. Never above the machine max. */
export function keyFeed({ shift, slow, rapid, maxRate = 10000 }) {
  return Math.min(shift ? rapid : slow, maxRate);
}
