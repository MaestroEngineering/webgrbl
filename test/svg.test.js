import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTransform, apply, parsePathData, pathToSubpaths, arcToCubics, importSvgTree, parseLength, shapeToPathData } from '../src/svg/parse.js';
import { pathsBounds } from '../src/canvas/scene.js';

const t = (tag, attrs = {}, ...children) => ({ tag, attrs, children });
const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} !~ ${b}`);
const size = (paths) => { const b = pathsBounds(paths); return [b.maxX - b.minX, b.maxY - b.minY]; };

test('parseTransform composes left to right (rightmost applies first)', () => {
  const m = parseTransform('translate(10 0) scale(2)');
  assert.deepEqual(apply(m, [1, 1]), [12, 2]);
  const r = parseTransform('rotate(90)');
  const p = apply(r, [1, 0]); close(p[0], 0); close(p[1], 1);
  const rc = parseTransform('rotate(180, 5, 5)');
  const q = apply(rc, [0, 0]); close(q[0], 10); close(q[1], 10);
});

test('parsePathData handles compact numbers, implicit repeats and arc flags', () => {
  assert.deepEqual(parsePathData('M10-5l.5.5').map((c) => c.args), [[10, -5], [0.5, 0.5]]);
  assert.deepEqual(parsePathData('M0 0 10 10 20 0').map((c) => c.cmd), ['M', 'L', 'L']);
  const arc = parsePathData('a1 1 0 00.5.5');
  assert.deepEqual(arc[0].args, [1, 1, 0, 0, 0, 0.5, 0.5]);
  assert.throws(() => parsePathData('M 1 2 X'), /Unknown path command/);
  assert.throws(() => parsePathData('M 1'), /Malformed/);
});

test('relative commands, close and implicit new subpath after Z', () => {
  const subs = pathToSubpaths('m 10 10 l 5 0 l 0 5 z l 3 3');
  assert.equal(subs.length, 2);
  assert.equal(subs[0].closed, true);
  assert.deepEqual(subs[1].start, [10, 10]); // continues from the closed subpath's start
});

test('arcToCubics: a quarter circle stays on the circle', () => {
  const cubics = arcToCubics(1, 0, 1, 1, 0, 0, 1, 0, 1);
  assert.equal(cubics.length, 1);
  const [x1, y1, x2, y2, x, y] = cubics[0];
  close(x, 0); close(y, 1);
  // mid-point of the bezier at t=.5 should be on the unit circle
  const mx = 0.125 * 1 + 0.375 * x1 + 0.375 * x2 + 0.125 * x, my = 0.125 * 0 + 0.375 * y1 + 0.375 * y2 + 0.125 * y;
  close(Math.hypot(mx, my), 1, 1e-3);
  assert.equal(arcToCubics(0, 0, 0, 5, 0, 0, 1, 3, 3), null); // zero radius -> line
});

test('viewBox + mm width/height give real millimetres', () => {
  const svg = t('svg', { width: '50mm', height: '30mm', viewBox: '0 0 50 30' }, t('rect', { x: 0, y: 0, width: 50, height: 30, fill: 'none', stroke: '#f00' }));
  const r = importSvgTree(svg);
  const [w, h] = size(r.paths);
  close(w, 50); close(h, 30);
  assert.equal(r.paths[0].closed, true);
  assert.equal(r.paths[0].layer, '#ff0000');
});

test('scaled viewBox: 100mm wide for a 10-unit viewBox', () => {
  const svg = t('svg', { width: '100mm', height: '100mm', viewBox: '0 0 10 10' }, t('line', { x1: 0, y1: 0, x2: 10, y2: 0, stroke: 'black' }));
  close(size(importSvgTree(svg).paths)[0], 100);
});

test('no size information assumes 96 dpi', () => {
  const svg = t('svg', {}, t('rect', { width: 96, height: 96 }));
  close(size(importSvgTree(svg).paths)[0], 25.4);
});

test('Y is flipped so SVG "down" becomes machine "down"', () => {
  const svg = t('svg', { width: '10mm', height: '10mm', viewBox: '0 0 10 10' }, t('line', { x1: 0, y1: 0, x2: 0, y2: 10, stroke: '#000' }));
  const [a, b] = importSvgTree(svg).paths[0].points;
  assert.ok(b[1] < a[1]);
});

test('circle radius survives the arc -> bezier -> polyline conversion', () => {
  const svg = t('svg', { width: '40mm', height: '40mm', viewBox: '0 0 40 40' }, t('circle', { cx: 20, cy: 20, r: 15, stroke: '#00f', fill: 'none' }));
  const { paths } = importSvgTree(svg);
  const b = pathsBounds(paths);
  const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2;
  close(b.maxX - b.minX, 30, 0.02);
  for (const [x, y] of paths[0].points) close(Math.hypot(x - cx, y - cy), 15, 0.02);
});

test('group transforms and nested groups apply to children', () => {
  const svg = t('svg', { width: '100mm', height: '100mm', viewBox: '0 0 100 100' },
    t('g', { transform: 'translate(10 0)' }, t('g', { transform: 'scale(2)' }, t('line', { x1: 0, y1: 0, x2: 5, y2: 0, stroke: '#000' }))));
  const [a, b] = importSvgTree(svg).paths[0].points;
  close(a[0], 10); close(b[0], 20);
});

test('layers come from stroke, then fill; style attribute beats presentation attributes', () => {
  const svg = t('svg', { viewBox: '0 0 10 10' },
    t('rect', { width: 4, height: 4, stroke: 'red', fill: 'none' }),
    t('rect', { width: 4, height: 4, fill: '#0f0' }),
    t('rect', { width: 4, height: 4, stroke: 'red', style: 'stroke:#00F' }));
  assert.deepEqual(importSvgTree(svg).paths.map((p) => p.layer), ['red', '#00ff00', '#0000ff']);
});

test('display:none and defs are skipped; shapes with no stroke or fill are reported', () => {
  const svg = t('svg', { viewBox: '0 0 10 10' },
    t('defs', {}, t('rect', { width: 1, height: 1 })),
    t('g', { style: 'display:none' }, t('rect', { width: 1, height: 1 })),
    t('rect', { width: 2, height: 2, fill: 'none' }));
  const r = importSvgTree(svg);
  assert.equal(r.paths.length, 0);
  assert.ok(r.warnings.some((w) => /no visible stroke or fill/.test(w)));
});

test('use references an element by id with x/y offset', () => {
  const svg = t('svg', { width: '100mm', height: '100mm', viewBox: '0 0 100 100' },
    t('defs', {}, t('line', { id: 'l', x1: 0, y1: 0, x2: 10, y2: 0, stroke: '#000' })),
    t('use', { href: '#l', x: 30, y: 0 }));
  const [a, b] = importSvgTree(svg).paths[0].points;
  close(a[0], 30); close(b[0], 40);
});

test('text, images and stylesheets are reported', () => {
  const svg = t('svg', { viewBox: '0 0 10 10' }, t('text', {}), t('image', {}), t('style', {}), t('rect', { width: 1, height: 1 }));
  const w = importSvgTree(svg).warnings.join(' | ');
  assert.match(w, /text skipped.*paths/);
  assert.match(w, /image skipped/);
  assert.match(w, /CSS/);
});

test('rounded rect and polygon shapes', () => {
  assert.match(shapeToPathData('rect', { width: 10, height: 10, rx: 2 }), /A2 2/);
  assert.equal(shapeToPathData('polygon', { points: '0,0 10,0 10,10' }), 'M0 0L10 0L10 10Z');
  assert.equal(shapeToPathData('rect', { width: 0, height: 5 }), '');
});

test('parseLength understands units and rejects percentages', () => {
  close(parseLength('2in'), 50.8); close(parseLength('10mm'), 10); close(parseLength('96'), 25.4); close(parseLength('1cm'), 10);
  assert.equal(parseLength('100%'), null);
  assert.equal(parseLength(undefined), null);
});
