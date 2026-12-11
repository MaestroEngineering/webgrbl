import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseDxf, bulgeArc, sampleBSpline } from '../src/dxf/parse.js';
import { chainPaths } from '../src/dxf/chain.js';

const dxf = (entities, { units } = {}) => {
  const out = [];
  const push = (c, v) => out.push(String(c), String(v));
  push(0, 'SECTION'); push(2, 'HEADER');
  if (units !== undefined) { push(9, '$INSUNITS'); push(70, units); }
  push(0, 'ENDSEC');
  push(0, 'SECTION'); push(2, 'ENTITIES');
  for (const [type, ...pairs] of entities) { push(0, type); for (const [c, v] of pairs) push(c, v); }
  push(0, 'ENDSEC'); push(0, 'EOF');
  return out.join('\n');
};
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);

test('LINE with mm units', () => {
  const r = parseDxf(dxf([['LINE', [8, 'CUT'], [10, 0], [20, 0], [11, 10], [21, 5]]], { units: 4 }));
  assert.equal(r.units, 'mm');
  assert.deepEqual(r.paths[0].points, [[0, 0], [10, 5]]);
  assert.equal(r.paths[0].layer, 'CUT');
  assert.deepEqual(r.warnings, []);
});

test('inch files are converted to millimetres', () => {
  const r = parseDxf(dxf([['LINE', [10, 0], [20, 0], [11, 1], [21, 0]]], { units: 1 }));
  close(r.paths[0].points[1][0], 25.4);
});

test('missing units warns and assumes mm', () => {
  const r = parseDxf(dxf([['LINE', [10, 0], [20, 0], [11, 1], [21, 0]]]));
  assert.ok(r.warnings.some((w) => /no unit/.test(w)));
});

test('LWPOLYLINE closed rectangle', () => {
  const r = parseDxf(dxf([['LWPOLYLINE', [70, 1], [10, 0], [20, 0], [10, 20], [20, 0], [10, 20], [20, 10], [10, 0], [20, 10]]], { units: 4 }));
  assert.equal(r.paths[0].closed, true);
  assert.equal(r.paths[0].points.length, 4);
});

test('bulge 1 is a semicircle on the right of travel', () => {
  const pts = bulgeArc({ x: 0, y: 0 }, { x: 2, y: 0 }, 1);
  assert.ok(pts.length > 5);
  for (const [x, y] of pts) { close(Math.hypot(x - 1, y), 1, 1e-9); assert.ok(y < 0); }
});

test('CIRCLE becomes a closed polygon of the right radius', () => {
  const r = parseDxf(dxf([['CIRCLE', [10, 5], [20, 5], [40, 3]]], { units: 4 }));
  assert.equal(r.paths[0].closed, true);
  for (const [x, y] of r.paths[0].points) close(Math.hypot(x - 5, y - 5), 3, 1e-9);
});

test('ARC goes counter-clockwise from start to end angle', () => {
  const r = parseDxf(dxf([['ARC', [10, 0], [20, 0], [40, 10], [50, 0], [51, 90]]], { units: 4 }));
  const p = r.paths[0].points;
  close(p[0][0], 10); close(p[0][1], 0);
  close(p.at(-1)[0], 0, 1e-9); close(p.at(-1)[1], 10);
});

test('quadratic B-spline passes through the expected midpoint', () => {
  const pts = sampleBSpline(2, [0, 0, 0, 1, 1, 1], [[0, 0], [1, 2], [2, 0]], 16);
  assert.deepEqual(pts[0], [0, 0]);
  assert.deepEqual(pts.at(-1), [2, 0]);
  const mid = pts[8];
  close(mid[0], 1); close(mid[1], 1);
});

test('unsupported entities are reported, text gets a specific hint', () => {
  const r = parseDxf(dxf([['TEXT', [10, 0], [20, 0], [1, 'hi']], ['HATCH', [10, 0]], ['LINE', [10, 0], [20, 0], [11, 1], [21, 1]]], { units: 4 }));
  assert.equal(r.paths.length, 1);
  assert.ok(r.warnings.some((w) => /TEXT skipped.*curves/.test(w)));
  assert.ok(r.warnings.some((w) => /HATCH/.test(w)));
});

test('binary and garbage input are rejected', () => {
  assert.throws(() => parseDxf('AutoCAD Binary DXF\r\n\x1a'), /Binary DXF/);
  assert.throws(() => parseDxf('hello\nworld'), /Not a valid/);
});

test('chainPaths joins loose lines into a closed loop, regardless of direction', () => {
  const lines = [
    { layer: 'A', closed: false, points: [[0, 0], [10, 0]] },
    { layer: 'A', closed: false, points: [[10, 10], [10, 0]] }, // reversed
    { layer: 'A', closed: false, points: [[10, 10], [0, 10]] },
    { layer: 'A', closed: false, points: [[0, 10], [0, 0]] },
  ];
  const out = chainPaths(lines);
  assert.equal(out.length, 1);
  assert.equal(out[0].closed, true);
  assert.equal(out[0].points.length, 4);
});

test('chainPaths keeps layers separate and leaves open chains open', () => {
  const out = chainPaths([
    { layer: 'A', closed: false, points: [[0, 0], [5, 0]] },
    { layer: 'B', closed: false, points: [[5, 0], [9, 0]] },
    { layer: 'A', closed: false, points: [[5, 0], [5, 5]] },
  ]);
  assert.equal(out.length, 2);
  assert.ok(out.every((p) => !p.closed));
});

test('chainPaths joins endpoints within tolerance', () => {
  const out = chainPaths([
    { layer: 'A', closed: false, points: [[0, 0], [10, 0]] },
    { layer: 'A', closed: false, points: [[10.004, 0.003], [10, 10]] },
  ], 0.01);
  assert.equal(out.length, 1);
  assert.equal(out[0].points.length, 3);
});
