import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GrblStreamer, sanitizeLines } from '../src/grbl/streamer.js';
import { FakeGrbl } from './fake-grbl.js';

function rig(opts = {}) {
  const grbl = new FakeGrbl(opts.grbl);
  const events = { done: 0, errors: [], progress: [] };
  const streamer = new GrblStreamer({
    write: (d) => grbl.write(d),
    onDone: () => events.done++,
    onError: (e) => events.errors.push(e),
    onProgress: (p) => events.progress.push(p),
    ...opts.streamer,
  });
  grbl.onLine = (l) => streamer.handleLine(l);
  const run = (maxTicks = 100000) => {
    for (let i = 0; i < maxTicks && grbl.tick(); i++);
  };
  return { grbl, streamer, events, run };
}

test('sanitizeLines strips comments, whitespace and blanks', () => {
  assert.deepEqual(
    sanitizeLines(['G0 X1 Y2 ; move', '  ', '(setup) G21', '', 'M5']),
    ['G0 X1 Y2', 'G21', 'M5'],
  );
});

test('streams every line in order and finishes', () => {
  const { grbl, streamer, events, run } = rig();
  const input = Array.from({ length: 50 }, (_, i) => `G1 X${i} Y${i} F1000`);
  streamer.load(input);
  streamer.start();
  run();
  assert.deepEqual(grbl.executed, input);
  assert.equal(events.done, 1);
  assert.equal(streamer.acked, 50);
});

test('never overflows the controller RX buffer', () => {
  const { grbl, streamer, run } = rig();
  const input = Array.from({ length: 2000 }, (_, i) => `G1 X${(i * 0.137).toFixed(3)} Y${(i * 0.291).toFixed(3)} S${i % 1000}`);
  streamer.load(input);
  streamer.start();
  run();
  assert.equal(grbl.overflowed, false);
  assert.ok(grbl.maxBuffered <= 127, `max buffered was ${grbl.maxBuffered}`);
  assert.equal(grbl.executed.length, 2000);
});

test('keeps the buffer well filled (character counting, not stop-and-wait)', () => {
  const { grbl, streamer } = rig();
  streamer.load(Array.from({ length: 100 }, () => 'G1 X1 Y1'));
  streamer.start();
  assert.ok(grbl.queue.length > 5, `only ${grbl.queue.length} lines queued up-front`);
});

test('halts on error and reports the offending line', () => {
  const { grbl, streamer, events, run } = rig();
  streamer.load(['G0 X0', 'G1 BAD', 'G1 X2', 'G1 X3']);
  streamer.start();
  run();
  assert.equal(events.errors.length, 1);
  assert.equal(events.errors[0].line, 'G1 BAD');
  assert.equal(events.errors[0].index, 1);
  assert.equal(events.done, 0);
  assert.equal(streamer.running, false);
});

test('can continue past errors when haltOnError is false', () => {
  const { streamer, events, run } = rig({ streamer: { haltOnError: false } });
  streamer.load(['G0 X0', 'G1 BAD', 'G1 X2']);
  streamer.start();
  run();
  assert.equal(events.errors.length, 1);
  assert.equal(events.done, 1);
});

test('rejects a line longer than the controller buffer', () => {
  const { streamer } = rig();
  assert.throws(() => streamer.load(['G1 ' + 'X'.repeat(200)]), /exceeds controller buffer/);
});

test('hold and resume send realtime bytes and gate execution', () => {
  const { grbl, streamer, events, run } = rig();
  streamer.load(['G0 X1', 'G0 X2', 'G0 X3']);
  streamer.start();
  streamer.hold();
  run();
  assert.equal(grbl.executed.length, 0, 'nothing executes while held');
  streamer.resume();
  run();
  assert.equal(grbl.executed.length, 3);
  assert.equal(events.done, 1);
  assert.deepEqual(grbl.realtime, ['!', '~']);
});

test('abort sends soft reset and clears the stream', () => {
  const { grbl, streamer } = rig();
  streamer.load(['G0 X1', 'G0 X2']);
  streamer.start();
  streamer.abort();
  assert.deepEqual(grbl.realtime, ['\x18']);
  assert.equal(grbl.queue.length, 0);
  assert.equal(streamer.total, 0);
});

test('ignores status reports and stray acks', () => {
  const { streamer } = rig();
  assert.equal(streamer.handleLine('<Idle|MPos:0,0,0>'), false);
  assert.equal(streamer.handleLine('ok'), true); // nothing in flight: ignored
  assert.equal(streamer.acked, 0);
});

test('acks that drain after a halt do not report progress or completion', () => {
  const { streamer, events, run } = rig();
  streamer.load(['G0 X0', 'G1 BAD', 'G1 X2', 'G1 X3']);
  streamer.start();
  run(); // all four were in flight; later acks arrive after the error
  assert.equal(streamer.halted, true);
  assert.equal(events.done, 0);
  assert.equal(streamer.inFlightBytes, 0);
  assert.equal(events.progress.at(-1)?.acked, 1);
});
