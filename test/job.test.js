import { test } from 'node:test';
import assert from 'node:assert/strict';
import { generateJob, hatch, orderPaths, pointInPolygon, moveSeconds } from '../src/job/gcode.js';
import { guessMode, suggestLayers, defaultOps, opWarnings, newOp } from '../src/job/operations.js';
import { Scene } from '../src/canvas/scene.js';

const bed = { x: 400, y: 415 };
const rect = (x0, y0, x1, y1, layer, closed = true) => ({ layer, closed, points: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]] });
function sceneWith(paths, at = [200, 200]) {
  const s = new Scene();
  const o = s.addVector('part', paths, at);
  return { s, o };
}
const op = (o) => newOp({ layer: '#ff0000', ...o });

test('cut: header, M4 dynamic power, F in mm/min, passes repeat the path, footer', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  const job = generateJob({ objects: s.objects, ops: [op({ mode: 'cut', power: 1000, speed: 6000, passes: 3 })], bed });
  const L = job.lines;
  assert.deepEqual(L.slice(0, 4), ['; WebGRBL job', 'G21', 'G90', 'M5']);
  assert.ok(L.includes('M4 S0'));
  assert.ok(L.some((l) => /^G1 X.* Y.* F6000 S1000$/.test(l)), 'first burn sets F6000 and S1000');
  assert.equal(L.filter((l) => l.startsWith('G0')).length, 2, 'one move to the start (passes 2 and 3 are already there) + return to origin');
  assert.equal(L.filter((l) => l.startsWith('G1')).length, 3 * 4);
  assert.equal(L.at(-2), 'M5');
  assert.equal(L.at(-1), 'G0 X0 Y0');
  assert.ok(job.stats.estSeconds > 0);
});

test('feed and power are modal: only emitted when they change', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  const { lines } = generateJob({ objects: s.objects, ops: [op({ mode: 'cut', passes: 2 })], bed });
  assert.equal(lines.filter((l) => l.startsWith('G1') && l.includes(' F')).length, 1);
  assert.equal(lines.filter((l) => l.includes(' S') && l.startsWith('G1')).length, 1);
});

test('speed above the machine limit is capped and reported', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  const job = generateJob({ objects: s.objects, ops: [op({ mode: 'cut', speed: 60000 })], bed, maxRate: 10000 });
  assert.ok(job.lines.some((l) => /F10000/.test(l)));
  assert.ok(job.warnings.some((w) => /capped to 10000 mm\/min/.test(w)));
});

test('power is clamped to the controller maximum', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  const { lines } = generateJob({ objects: s.objects, ops: [op({ mode: 'cut', power: 5000 })], bed, sMax: 1000 });
  assert.ok(lines.some((l) => /S1000$/.test(l)));
  assert.ok(!lines.some((l) => /S5000/.test(l)));
});

test('operations run engrave, then score, then cut regardless of list order', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000'), rect(20, 0, 30, 10, '#0000ff'), { layer: '#888888', closed: false, points: [[40, 0], [50, 10]] }]);
  const ops = [op({ name: 'Cut', mode: 'cut', layer: '#ff0000' }), op({ name: 'Score', mode: 'score', layer: '#888888' }), op({ name: 'Engrave', mode: 'fill', layer: '#0000ff' })];
  const job = generateJob({ objects: s.objects, ops, bed });
  assert.deepEqual(job.stats.ops.map((o) => o.name), ['Engrave', 'Score', 'Cut']);
});

test('cut order: inner holes before the outer contour', () => {
  const outer = rect(0, 0, 100, 100, 'c'), hole = rect(40, 40, 60, 60, 'c');
  const ordered = orderPaths([outer, hole], [0, 0], true);
  assert.equal(ordered[0].points.length, 4);
  assert.ok(ordered[0].points.every(([x]) => x >= 40 && x <= 60), 'hole first');
  assert.ok(ordered[1].points.some(([x]) => x === 0 || x === 100), 'outer last');
});

test('nearest-neighbour ordering reverses open paths and rotates closed ones', () => {
  const a = { closed: false, points: [[0, 0], [10, 0]] };
  const b = { closed: false, points: [[30, 0], [11, 0]] }; // nearer at its end
  const out = orderPaths([a, b], [0, 0], false);
  assert.deepEqual(out[1].points[0], [11, 0]);
  const sq = orderPaths([{ closed: true, points: [[0, 0], [10, 0], [10, 10], [0, 10]] }], [10, 10], true);
  assert.deepEqual(sq[0].points[0], [10, 10]);
});

test('hatch fills a square with the right number of scanlines and spans', () => {
  const lines = hatch([rect(0, 0, 10, 10, 'x')], 1);
  assert.equal(lines.length, 10);
  for (const l of lines) assert.deepEqual(l.segs, [[0, 10]]);
});

test('hatch uses even-odd so a hole is left unfilled', () => {
  const lines = hatch([rect(0, 0, 10, 10, 'x'), rect(4, 4, 6, 6, 'x')], 1);
  const mid = lines.find((l) => Math.abs(l.y - 4.5) < 1e-9);
  assert.deepEqual(mid.segs, [[0, 4], [6, 10]]);
  const top = lines.find((l) => Math.abs(l.y - 8.5) < 1e-9);
  assert.deepEqual(top.segs, [[0, 10]]);
});

test('fill engraving alternates scan direction and ignores open paths with a warning', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#0000ff'), { layer: '#0000ff', closed: false, points: [[0, 0], [5, 5]] }]);
  const job = generateJob({ objects: s.objects, ops: [op({ mode: 'fill', layer: '#0000ff', interval: 1 })], bed });
  const burns = job.lines.filter((l) => l.startsWith('G1'));
  assert.equal(burns.length, 10);
  const xs = burns.map((l) => +/X([-\d.]+)/.exec(l)[1]);
  assert.notEqual(xs[0], xs[1]); // right edge, then left edge: boustrophedon
  assert.ok(job.warnings.some((w) => /open path/.test(w)));
});

test('objects outside the bed make generation fail loudly', () => {
  const { s, o } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  s.moveTo(o.id, 395, 10);
  assert.throws(() => generateJob({ objects: s.objects, ops: [op({ mode: 'cut' })], bed }), /extends beyond the bed/);
});

test('bed bounds follow the work offset origin', () => {
  const { s, o } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  s.moveTo(o.id, -3, 10); // outside 0..400, but inside a bed whose lower-left is at -5
  assert.throws(() => generateJob({ objects: s.objects, ops: [op({ mode: 'cut' })], bed }), /beyond the bed/);
  assert.doesNotThrow(() => generateJob({ objects: s.objects, ops: [op({ mode: 'cut' })], bed, origin: [-5, 0] }));
});

test('unassigned, disabled and missing-layer operations are skipped with warnings', () => {
  const { s } = sceneWith([rect(0, 0, 10, 10, '#ff0000')]);
  const job = generateJob({ objects: s.objects, ops: [op({ name: 'A', layer: null }), op({ name: 'B', layer: '#123456' }), op({ name: 'C', enabled: false })], bed });
  assert.equal(job.stats.ops.length, 0);
  assert.equal(job.warnings.length, 2);
});

test('pointInPolygon and moveSeconds basics', () => {
  assert.equal(pointInPolygon([5, 5], rect(0, 0, 10, 10, 'x').points), true);
  assert.equal(pointInPolygon([15, 5], rect(0, 0, 10, 10, 'x').points), false);
  // 100 mm at 6000 mm/min (100 mm/s) with 500 mm/s²: 1 s cruise + 0.2 s accel/decel
  assert.ok(Math.abs(moveSeconds(100, 6000, 500) - 1.2) < 1e-9);
  assert.equal(moveSeconds(0, 6000, 500), 0);
});

test('layer guessing from names and colours', () => {
  assert.equal(guessMode('#ff0000'), 'cut');
  assert.equal(guessMode('red'), 'cut');
  assert.equal(guessMode('#0000ff'), 'score'); // blue: line engraving
  assert.equal(guessMode('#808080'), 'fill'); // grey and black: engrave fill
  assert.equal(guessMode('#000000'), 'fill');
  assert.equal(guessMode('#00aa00'), null);
  assert.equal(guessMode('CUT'), 'cut');
  assert.equal(guessMode('Engrave-layer'), 'fill');
  assert.equal(guessMode('SCORE'), 'score');
});

test('suggestLayers assigns each unassigned operation a matching layer once', () => {
  const ops = suggestLayers(['#0000ff', '#ff0000', '#999999', '#000000'], defaultOps());
  assert.deepEqual(ops.map((o) => [o.mode, o.layer]), [['fill', '#999999'], ['score', '#0000ff'], ['cut', '#ff0000']]);
  const kept = suggestLayers(['#ff0000'], [newOp({ mode: 'cut', layer: '#abcdef' })]);
  assert.equal(kept[0].layer, '#abcdef'); // never overrides a manual choice
});

test('opWarnings flags speeds and powers beyond the machine', () => {
  assert.equal(opWarnings(newOp({ speed: 6000, power: 1000 })).length, 0);
  assert.match(opWarnings(newOp({ speed: 60000 }), { maxRate: 10000 })[0], /above the machine limit of 10000 mm\/min/);
  assert.match(opWarnings(newOp({ power: 0 }))[0], /will not mark/);
});
