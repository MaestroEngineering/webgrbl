import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inBed, edgeDistance, clampJogStep, keyFeed, KEY_JOGS, EDGE_MARGIN } from '../src/grbl/jogging.js';

const bed = { x: 400, y: 415 };

test('edgeDistance counts room to each end minus the margin', () => {
  assert.equal(edgeDistance([10, 20, 0], 'x', 1, bed), 400 - 10 - EDGE_MARGIN);
  assert.equal(edgeDistance([10, 20, 0], 'x', -1, bed), 10 - EDGE_MARGIN);
  assert.equal(edgeDistance([10, 20, 0], 'y', 1, bed), 415 - 20 - EDGE_MARGIN);
  assert.equal(edgeDistance([10, 20, 0], 'y', -1, bed), 20 - EDGE_MARGIN);
});

test('edgeDistance never goes negative (at or beyond the edge)', () => {
  assert.equal(edgeDistance([0.2, 0, 0], 'x', -1, bed), 0);
  assert.equal(edgeDistance([405, 0, 0], 'x', 1, bed), 0);
});

test('clampJogStep passes through small steps unchanged', () => {
  assert.deepEqual(clampJogStep([100, 100, 0], { x: 10, y: -5 }, bed), { x: 10, y: -5 });
});

test('clampJogStep shortens steps that would leave the bed and drops axes with no room', () => {
  assert.deepEqual(clampJogStep([395, 100, 0], { x: 50, y: 10 }, bed), { x: 4, y: 10 });
  assert.deepEqual(clampJogStep([3, 100, 0], { x: -10, y: 0 }, bed), { x: -2 });
  assert.deepEqual(clampJogStep([400, 100, 0], { x: 10 }, bed), {});
});

test('arrow keys and WASD map to the same axes and directions', () => {
  assert.deepEqual(KEY_JOGS.ArrowRight, { axis: 'x', sign: 1 });
  assert.deepEqual(KEY_JOGS.ArrowDown, { axis: 'y', sign: -1 });
  for (const [wasd, arrow] of [['KeyD', 'ArrowRight'], ['KeyA', 'ArrowLeft'], ['KeyW', 'ArrowUp'], ['KeyS', 'ArrowDown']]) {
    assert.deepEqual(KEY_JOGS[wasd], KEY_JOGS[arrow]);
  }
});

test('keyFeed: shift is rapid, capped at the machine max', () => {
  assert.equal(keyFeed({ shift: false, slow: 1000, rapid: 8000 }), 1000);
  assert.equal(keyFeed({ shift: true, slow: 1000, rapid: 8000 }), 8000);
  assert.equal(keyFeed({ shift: true, slow: 1000, rapid: 20000, maxRate: 10000 }), 10000);
});

test('inBed accepts positions inside the bed and rejects other coordinate ranges', () => {
  assert.equal(inBed([3, 3, 0], bed), true);
  assert.equal(inBed([400, 415], bed), true);
  assert.equal(inBed([-397, -412], bed), false); // negative machine space
  assert.equal(inBed([250, 500], bed), false);
});
