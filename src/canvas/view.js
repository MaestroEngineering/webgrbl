import { objectBox, toScene, fitsBed } from './scene.js';

const PALETTE = ['#4fc3f7', '#ffb74d', '#81c784', '#ba68c8', '#e57373', '#fff176', '#4db6ac', '#f06292'];
const layerColor = (name) => {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(String(name));
  if (m) { // SVG colour layers: keep their hue, but lighten dark colours so they show on the dark bed
    const [r, g, b] = [m[1], m[2], m[3]].map((v) => parseInt(v, 16));
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    if (lum >= 0.35) return name;
    const mix = (c) => Math.round(c + (255 - c) * 0.55).toString(16).padStart(2, '0');
    return `#${mix(r)}${mix(g)}${mix(b)}`;
  }
  let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length];
};

/**
 * Canvas bed view with pan/zoom, selection, move and corner-handle scaling.
 * getMachine() -> { bed:{x,y}, origin:[ox,oy] (bed's lower-left in scene coords), head:[x,y]|null }
 */
export class CanvasView {
  constructor(canvas, scene, getMachine) {
    this.canvas = canvas;
    this.scene = scene;
    this.getMachine = getMachine;
    this.s = 1; this.ox = 0; this.oy = 0; // screen = (ox + x*s, oy - y*s)
    this.drag = null;
    this.job = null; // toolpath preview from generateJob
    this.dirty = false;
    this.fitted = false;
    this.ctx = canvas.getContext('2d');
    scene.onChange(() => this.invalidate());
    this.bind();
    new ResizeObserver(() => this.resize()).observe(canvas);
    this.resize();
  }

  resize() {
    const dpr = window.devicePixelRatio || 1;
    const r = this.canvas.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.dpr = dpr; this.cw = r.width; this.ch = r.height;
    if (!this.fitted && r.width > 10) this.fitBed();
    this.invalidate();
  }

  fitBed() {
    const { bed, origin } = this.getMachine();
    const pad = 28;
    this.s = Math.min((this.cw - 2 * pad) / bed.x, (this.ch - 2 * pad) / bed.y);
    this.ox = pad + (this.cw - 2 * pad - bed.x * this.s) / 2 - origin[0] * this.s;
    this.oy = this.ch - pad - (this.ch - 2 * pad - bed.y * this.s) / 2 + origin[1] * this.s;
    this.fitted = true;
    this.invalidate();
  }

  toScreen(x, y) { return [this.ox + x * this.s, this.oy - y * this.s]; }
  toMm(px, py) { return [(px - this.ox) / this.s, (this.oy - py) / this.s]; }
  pointer(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  invalidate() {
    if (this.dirty) return;
    this.dirty = true;
    requestAnimationFrame(() => { this.dirty = false; this.draw(); });
  }

  handles(o) {
    const b = objectBox(o);
    return [
      { id: 'sw', x: b.x0, y: b.y0, ax: b.x1, ay: b.y1 },
      { id: 'se', x: b.x1, y: b.y0, ax: b.x0, ay: b.y1 },
      { id: 'nw', x: b.x0, y: b.y1, ax: b.x1, ay: b.y0 },
      { id: 'ne', x: b.x1, y: b.y1, ax: b.x0, ay: b.y0 },
    ];
  }

  bind() {
    const c = this.canvas;
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const [px, py] = this.pointer(e);
      const [mx, my] = this.toMm(px, py);
      const f = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      this.s = Math.min(40, Math.max(0.2, this.s * f));
      this.ox = px - mx * this.s;
      this.oy = py + my * this.s;
      this.invalidate();
    }, { passive: false });

    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      const [px, py] = this.pointer(e);
      if (this.locked) { this.drag = { mode: 'pan', px, py, ox: this.ox, oy: this.oy }; return; } // job running: view only
      const sel = this.scene.selected;
      if (e.button === 1 || e.button === 2 || e.shiftKey && e.button === 0 && false) {
        this.drag = { mode: 'pan', px, py, ox: this.ox, oy: this.oy };
        return;
      }
      if (sel) {
        for (const h of this.handles(sel)) {
          const [hx, hy] = this.toScreen(h.x, h.y);
          if (Math.hypot(px - hx, py - hy) <= 9) {
            this.drag = { mode: 'scale', h, w0: sel.w, h0: sel.h, id: sel.id, dirX: h.x > h.ax ? 1 : -1, dirY: h.y > h.ay ? 1 : -1 };
            return;
          }
        }
      }
      const [mx, my] = this.toMm(px, py);
      const o = this.scene.hit(mx, my, 3 / this.s);
      if (o) {
        this.scene.select(o.id);
        this.drag = { mode: 'move', id: o.id, mx, my, x0: o.x, y0: o.y };
      } else {
        this.scene.select(null);
        this.drag = { mode: 'pan', px, py, ox: this.ox, oy: this.oy };
      }
    });

    c.addEventListener('pointermove', (e) => {
      const [px, py] = this.pointer(e);
      const d = this.drag;
      if (!d) { this.updateCursor(px, py); return; }
      if (d.mode === 'pan') { this.ox = d.ox + (px - d.px); this.oy = d.oy + (py - d.py); this.invalidate(); return; }
      const [mx, my] = this.toMm(px, py);
      if (d.mode === 'move') this.scene.moveTo(d.id, d.x0 + (mx - d.mx), d.y0 + (my - d.my));
      if (d.mode === 'scale') {
        const o = this.scene.byId(d.id);
        let w = Math.max(0.5, Math.abs(mx - d.h.ax)), h = Math.max(0.5, Math.abs(my - d.h.ay));
        if (o.lockAspect) { const f = Math.max(w / d.w0, h / d.h0); w = d.w0 * f; h = d.h0 * f; }
        this.scene.setBox(d.id, d.dirX > 0 ? d.h.ax : d.h.ax - w, d.dirY > 0 ? d.h.ay : d.h.ay - h, w, h);
      }
    });

    const end = () => { this.drag = null; };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('dblclick', () => this.fitBed());
  }

  updateCursor(px, py) {
    const sel = this.scene.selected;
    let cur = 'default';
    if (sel) {
      for (const h of this.handles(sel)) {
        const [hx, hy] = this.toScreen(h.x, h.y);
        if (Math.hypot(px - hx, py - hy) <= 9) { cur = h.id === 'sw' || h.id === 'ne' ? 'nesw-resize' : 'nwse-resize'; break; }
      }
    }
    if (cur === 'default') { const [mx, my] = this.toMm(px, py); if (this.scene.hit(mx, my, 3 / this.s)) cur = 'move'; }
    this.canvas.style.cursor = cur;
  }

  draw() {
    const { ctx, dpr } = this;
    const { bed, origin, head } = this.getMachine();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.cw, this.ch);
    ctx.fillStyle = '#0b0b0b';
    ctx.fillRect(0, 0, this.cw, this.ch);

    // bed
    const [bx0, by0] = this.toScreen(origin[0], origin[1] + bed.y);
    ctx.fillStyle = '#161616';
    ctx.fillRect(bx0, by0, bed.x * this.s, bed.y * this.s);
    ctx.lineWidth = 1;
    for (const [step, color, minPx] of [[10, '#1f1f1f', 5], [50, '#2a2a2a', 8]]) {
      if (step * this.s < minPx) continue;
      ctx.strokeStyle = color;
      ctx.beginPath();
      for (let x = 0; x <= bed.x; x += step) { const [sx] = this.toScreen(origin[0] + x, 0); ctx.moveTo(sx, by0); ctx.lineTo(sx, by0 + bed.y * this.s); }
      for (let y = 0; y <= bed.y; y += step) { const [, sy] = this.toScreen(0, origin[1] + y); ctx.moveTo(bx0, sy); ctx.lineTo(bx0 + bed.x * this.s, sy); }
      ctx.stroke();
    }
    ctx.strokeStyle = '#555';
    ctx.strokeRect(bx0 + 0.5, by0 + 0.5, bed.x * this.s, bed.y * this.s);
    // axis labels every 50 mm
    ctx.fillStyle = '#666'; ctx.font = '10px ui-monospace, monospace';
    if (this.s * 50 > 24) {
      for (let x = 0; x <= bed.x; x += 50) { const [sx, sy] = this.toScreen(origin[0] + x, origin[1]); ctx.fillText(String(x), sx + 2, sy + 11); }
      for (let y = 50; y <= bed.y; y += 50) { const [sx, sy] = this.toScreen(origin[0], origin[1] + y); ctx.fillText(String(y), sx - 24, sy - 2); }
    }
    // home corner (front-left)
    const [hx, hy] = this.toScreen(origin[0], origin[1]);
    ctx.fillStyle = '#6c6';
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx + 14, hy); ctx.lineTo(hx, hy - 14); ctx.closePath(); ctx.fill();
    ctx.fillText('HOME', hx + 16, hy - 3);

    // objects
    for (const o of this.scene.objects) {
      const inside = fitsBed(o, bed, origin);
      if (o.kind === 'image') {
        const [x, y] = this.toScreen(o.x, o.y + o.h);
        ctx.globalAlpha = inside ? 0.85 : 0.5;
        ctx.drawImage(o.bitmap, x, y, o.w * this.s, o.h * this.s);
        ctx.globalAlpha = 1;
      } else {
        ctx.lineWidth = 1.25;
        for (const p of o.paths) {
          ctx.strokeStyle = inside ? layerColor(p.layer) : '#e66';
          ctx.beginPath();
          p.points.forEach((pt, i) => { const [sx, sy] = this.toScreen(...toScene(o, pt)); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
          if (p.closed) ctx.closePath();
          ctx.stroke();
        }
      }
      const sel = o.id === this.scene.selectedId;
      const [x0, y1] = this.toScreen(o.x, o.y), [x1, y0] = this.toScreen(o.x + o.w, o.y + o.h);
      ctx.strokeStyle = !inside ? '#e66' : sel ? '#f90' : '#444';
      ctx.setLineDash(sel ? [] : [3, 3]);
      ctx.lineWidth = 1;
      ctx.strokeRect(x0, y0, x1 - x0, y1 - y0);
      ctx.setLineDash([]);
      if (sel) {
        ctx.fillStyle = '#f90';
        for (const h of this.handles(o)) { const [sx, sy] = this.toScreen(h.x, h.y); ctx.fillRect(sx - 4, sy - 4, 8, 8); }
        ctx.fillStyle = inside ? '#f90' : '#e66';
        ctx.fillText(`${o.w.toFixed(1)} × ${o.h.toFixed(1)} mm${inside ? '' : '  — OUTSIDE BED'}`, x0, y0 - 5);
      }
    }

    // toolpath preview
    if (this.job) {
      const { burn, travel } = this.job;
      if (travel.length < 40000) {
        ctx.strokeStyle = 'rgba(160,160,160,0.35)'; ctx.lineWidth = 0.6; ctx.setLineDash([2, 3]);
        ctx.beginPath();
        for (const [x0, y0, x1, y1] of travel) { const [a, b] = this.toScreen(x0, y0), [c, d] = this.toScreen(x1, y1); ctx.moveTo(a, b); ctx.lineTo(c, d); }
        ctx.stroke(); ctx.setLineDash([]);
      }
      const colors = { fill: 'rgba(120,200,255,0.55)', score: 'rgba(255,183,77,0.9)', cut: 'rgba(255,82,82,0.95)' };
      for (const mode of ['fill', 'score', 'cut']) {
        ctx.strokeStyle = colors[mode]; ctx.lineWidth = mode === 'fill' ? 0.8 : 1.4;
        ctx.beginPath();
        for (const b of burn) {
          if (b.mode !== mode) continue;
          b.pts.forEach((pt, i) => { const [sx, sy] = this.toScreen(pt[0], pt[1]); i ? ctx.lineTo(sx, sy) : ctx.moveTo(sx, sy); });
        }
        ctx.stroke();
      }
    }

    // laser head
    if (head) {
      const [sx, sy] = this.toScreen(head[0], head[1]);
      ctx.strokeStyle = '#f33'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(sx - 9, sy); ctx.lineTo(sx + 9, sy); ctx.moveTo(sx, sy - 9); ctx.lineTo(sx, sy + 9); ctx.stroke();
      ctx.beginPath(); ctx.arc(sx, sy, 5, 0, Math.PI * 2); ctx.stroke();
    }
  }
}
