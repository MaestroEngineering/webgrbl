import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStatus, parseSettings, parseInfo, describeError, describeAlarm } from '../src/grbl/parse.js';
import { LineSplitter } from '../src/grbl/serial.js';

test('parseStatus: idle with MPos and FS', () => {
  const s = parseStatus('<Idle|MPos:1.000,2.500,0.000|FS:0,0>');
  assert.equal(s.state, 'Idle');
  assert.deepEqual(s.mpos, [1, 2.5, 0]);
  assert.equal(s.feed, 0);
  assert.equal(s.spindle, 0);
});

test('parseStatus: substate, WPos, WCO, buffer, pins, overrides', () => {
  const s = parseStatus('<Hold:0|WPos:0.000,0.000,0.000|Bf:15,127|Pn:XYZ|WCO:10.000,20.000,0.000|Ov:100,100,100>');
  assert.equal(s.state, 'Hold');
  assert.equal(s.substate, 0);
  assert.deepEqual(s.wpos, [0, 0, 0]);
  assert.deepEqual(s.wco, [10, 20, 0]);
  assert.deepEqual(s.buffer, { blocks: 15, bytes: 127 });
  assert.equal(s.pins, 'XYZ');
  assert.deepEqual(s.overrides, [100, 100, 100]);
});

test('parseStatus returns null for non-status lines', () => {
  assert.equal(parseStatus('ok'), null);
  assert.equal(parseStatus('$30=1000'), null);
});

test('parseSettings and parseInfo', () => {
  assert.deepEqual(parseSettings(['$30=1000', '$32=1', 'junk', '$130=400.000']), { 30: 1000, 32: 1, 130: 400 });
  assert.deepEqual(parseInfo(['[VER:1.1h:x]', '[OPT:V,15,128]']), { VER: '1.1h:x', OPT: 'V,15,128' });
});

test('describeError / describeAlarm', () => {
  assert.match(describeError('error:20'), /Unsupported/);
  assert.match(describeAlarm('ALARM:1'), /Hard limit/);
  assert.equal(describeError('ok'), 'ok');
});

test('LineSplitter handles chunked input and CRLF', () => {
  const s = new LineSplitter();
  assert.deepEqual(s.push('ok\r\n<Idle|MP'), ['ok']);
  assert.deepEqual(s.push('os:0,0,0>\r\n\r\nok'), ['<Idle|MPos:0,0,0>']);
  assert.deepEqual(s.push('\n'), ['ok']);
});
