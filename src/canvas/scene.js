// Scene model: objects placed on the bed. All coordinates in millimetres,
// Y up, origin at work zero. Pure logic (no DOM) so it can be tested.

let seq = 1;

export function pathsBounds(paths) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const p of paths) for (const [x, y] of p.points) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return { minX, minY, maxX, maxY };
}

export const objectBox = (o) => ({ x0: o.x, y0: o.y, x1: o.x + o.w, y1: o.y + o.h });

/** Map a point from an object's own coordinates to scene (bed) coordinates. */
export function toScene(o, [px, py]) {
  return [o.x + (px - o.minX) * (o.w / o.baseW), o.y + (py - o.minY) * (o.h / o.baseH)];
}

export function fitsBed(o, bed, origin = [0, 0]) {
  const b = objectBox(o);
  return b.x0 >= origin[0] - 1e-6 && b.y0 >= origin[1] - 1e-6 && b.x1 <= origin[0] + bed.x + 1e-6 && b.y1 <= origin[1] + bed.y + 1e-6;
}

export function unionBox(objs) {
  if (!objs.length) return null;
  const bs = objs.map(objectBox);
  return { x0: Math.min(...bs.map((b) => b.x0)), y0: Math.min(...bs.map((b) => b.y0)), x1: Math.max(...bs.map((b) => b.x1)), y1: Math.max(...bs.map((b) => b.y1)) };
}

export class Scene {
  constructor() {
    this.objects = [];
    this.selectedId = null;
    this.listeners = [];
  }
  onChange(fn) { this.listeners.push(fn); }
  emit() { for (const fn of this.listeners) fn(this); }
  get selected() { return this.objects.find((o) => o.id === this.selectedId) ?? null; }
  byId(id) { return this.objects.find((o) => o.id === id) ?? null; }

  _place(o, center) {
    o.x = center[0] - o.w / 2;
    o.y = center[1] - o.h / 2;
    o.id = seq++;
    o.lockAspect = true;
    this.objects.push(o);
    this.selectedId = o.id;
    this.emit();
    return o;
  }

  addVector(name, paths, center = [0, 0]) {
    const b = pathsBounds(paths);
    const baseW = Math.max(b.maxX - b.minX, 0.001), baseH = Math.max(b.maxY - b.minY, 0.001);
    return this._place({ kind: 'vector', name, paths, minX: b.minX, minY: b.minY, baseW, baseH, w: baseW, h: baseH }, center);
  }

  /** bitmap: anything drawable (ImageBitmap/HTMLImageElement) with width/height in pixels. */
  addImage(name, bitmap, center = [0, 0], maxSize = 100) {
    const f = Math.min(1, maxSize / Math.max(bitmap.width, bitmap.height));
    const w = bitmap.width * f, h = bitmap.height * f;
    return this._place({ kind: 'image', name, bitmap, minX: 0, minY: 0, baseW: bitmap.width, baseH: bitmap.height, w, h }, center);
  }

  select(id) { this.selectedId = id; this.emit(); }

  remove(id) {
    this.objects = this.objects.filter((o) => o.id !== id);
    if (this.selectedId === id) this.selectedId = this.objects.at(-1)?.id ?? null;
    this.emit();
  }

  duplicate(id) {
    const o = this.byId(id);
    if (!o) return null;
    const c = { ...o, name: o.name + ' copy', id: seq++, x: o.x + 5, y: o.y - 5 };
    this.objects.push(c);
    this.selectedId = c.id;
    this.emit();
    return c;
  }

  moveTo(id, x, y) { const o = this.byId(id); if (o) { o.x = x; o.y = y; this.emit(); } }
  moveBy(id, dx, dy) { const o = this.byId(id); if (o) { o.x += dx; o.y += dy; this.emit(); } }

  setSize(id, { w, h }) {
    const o = this.byId(id);
    if (!o) return;
    const aspect = o.baseW / o.baseH;
    if (w !== undefined && w > 0) { o.w = w; if (o.lockAspect) o.h = w / aspect; }
    else if (h !== undefined && h > 0) { o.h = h; if (o.lockAspect) o.w = h * aspect; }
    this.emit();
  }

  setBox(id, x0, y0, w, h) { const o = this.byId(id); if (o) { o.x = x0; o.y = y0; o.w = w; o.h = h; this.emit(); } }

  center(id, center) { const o = this.byId(id); if (o) { o.x = center[0] - o.w / 2; o.y = center[1] - o.h / 2; this.emit(); } }

  /** Scale the object down (never up) to fit inside the bed, then centre it. */
  fitToBed(id, bed, origin = [0, 0], margin = 0) {
    const o = this.byId(id);
    if (!o) return;
    const f = Math.min((bed.x - 2 * margin) / o.w, (bed.y - 2 * margin) / o.h);
    if (f < 1) { o.w *= f; o.h *= f; }
    o.x = origin[0] + bed.x / 2 - o.w / 2;
    o.y = origin[1] + bed.y / 2 - o.h / 2;
    this.emit();
  }

  /** Topmost object under (x, y), or null. */
  hit(x, y, tol = 0) {
    for (let i = this.objects.length - 1; i >= 0; i--) {
      const b = objectBox(this.objects[i]);
      if (x >= b.x0 - tol && x <= b.x1 + tol && y >= b.y0 - tol && y <= b.y1 + tol) return this.objects[i];
    }
    return null;
  }
}
