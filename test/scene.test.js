import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Scene, toScene, fitsBed, unionBox, objectBox } from '../src/canvas/scene.js';

const square = [{ layer: '0', closed: true, points: [[10, 10], [30, 10], [30, 20], [10, 20]] }]; // 20 x 10
const bed = { x: 400, y: 415 };

test('addVector centres the object and selects it', () => {
  const s = new Scene();
  const o = s.addVector('sq', square, [200, 207.5]);
  assert.equal(o.w, 20); assert.equal(o.h, 10);
  assert.equal(o.x, 190); assert.equal(o.y, 202.5);
  assert.equal(s.selectedId, o.id);
});

test('toScene maps object coordinates through position and size', () => {
  const s = new Scene();
  const o = s.addVector('sq', square, [100, 100]); // box 90..110 x 95..105
  assert.deepEqual(toScene(o, [10, 10]), [90, 95]);
  assert.deepEqual(toScene(o, [30, 20]), [110, 105]);
  s.setSize(o.id, { w: 40 }); // lock aspect: h = 20
  assert.equal(o.h, 20);
  assert.deepEqual(toScene(o, [30, 20]), [o.x + 40, o.y + 20]);
});

test('setSize respects the aspect lock and can be unlocked', () => {
  const s = new Scene();
  const o = s.addVector('sq', square, [0, 0]);
  s.setSize(o.id, { h: 30 });
  assert.equal(o.w, 60);
  o.lockAspect = false;
  s.setSize(o.id, { w: 10 });
  assert.equal(o.w, 10); assert.equal(o.h, 30);
});

test('addImage scales large images down to fit 100 mm and keeps aspect', () => {
  const s = new Scene();
  const o = s.addImage('p.png', { width: 2000, height: 1000 }, [200, 200]);
  assert.equal(o.w, 100); assert.equal(o.h, 50);
});

test('fitsBed detects objects hanging off the bed', () => {
  const s = new Scene();
  const o = s.addVector('sq', square, [200, 200]);
  assert.equal(fitsBed(o, bed), true);
  s.moveTo(o.id, 395, 10);
  assert.equal(fitsBed(o, bed), false);
  s.moveTo(o.id, -1, 10);
  assert.equal(fitsBed(o, bed), false);
  assert.equal(fitsBed(o, bed, [-5, 0]), true); // bed shifted by a work offset
});

test('fitToBed shrinks oversize objects, never enlarges, and centres', () => {
  const s = new Scene();
  const big = s.addVector('big', [{ layer: '0', closed: false, points: [[0, 0], [800, 0], [800, 100]] }], [0, 0]);
  s.fitToBed(big.id, bed);
  assert.ok(Math.abs(big.w - 400) < 1e-9);
  assert.ok(fitsBed(big, bed));
  const small = s.addVector('sq', square, [0, 0]);
  s.fitToBed(small.id, bed);
  assert.equal(small.w, 20);
  assert.equal(small.x + small.w / 2, 200);
});

test('hit returns the topmost object under the point', () => {
  const s = new Scene();
  const a = s.addVector('a', square, [100, 100]);
  const b = s.addVector('b', square, [105, 100]); // overlaps a
  assert.equal(s.hit(103, 100).id, b.id);
  assert.equal(s.hit(92, 100).id, a.id);
  assert.equal(s.hit(300, 300), null);
});

test('remove, duplicate and unionBox', () => {
  const s = new Scene();
  const a = s.addVector('a', square, [50, 50]);
  const d = s.duplicate(a.id);
  assert.equal(s.objects.length, 2);
  assert.equal(d.x, a.x + 5);
  const u = unionBox(s.objects);
  assert.equal(u.x0, Math.min(a.x, d.x));
  s.remove(d.id);
  assert.equal(s.objects.length, 1);
  assert.equal(s.selectedId, a.id);
  assert.equal(objectBox(a).x1, a.x + 20);
});

test('change listeners fire on edits', () => {
  const s = new Scene();
  let n = 0;
  s.onChange(() => n++);
  const o = s.addVector('a', square, [0, 0]);
  s.moveBy(o.id, 1, 1);
  s.setSize(o.id, { w: 5 });
  assert.equal(n, 3);
});
