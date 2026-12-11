import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GrblController } from '../src/grbl/controller.js';
import { FakeGrbl } from './fake-grbl.js';

function rig() {
  const grbl = new FakeGrbl();
  const transport = {
    write: (d) => grbl.write(d),
    writeByte: (b) => grbl.write(String.fromCharCode(b)),
    onLine: () => {},
  };
  const ctrl = new GrblController(transport);
  grbl.onLine = (l) => transport.onLine(l);
  const log = [];
  ctrl.on('line', (e) => log.push(e));
  return { grbl, ctrl, log };
}

test('readSettings resolves parsed $$ output', async () => {
  const { grbl, ctrl } = rig();
  const p = ctrl.readSettings();
  grbl.tick();
  const s = await p;
  assert.equal(s[30], 1000);
  assert.equal(s[130], 400);
});

test('readInfo resolves parsed $I output', async () => {
  const { grbl, ctrl } = rig();
  const p = ctrl.readInfo();
  grbl.tick();
  assert.match((await p).VER, /^1\.1h/);
});

test('command rejects with a described error on error:N', async () => {
  const { grbl, ctrl } = rig();
  const p = ctrl.command('G1 BAD');
  grbl.tick();
  await assert.rejects(p, /error:20.*Unsupported/);
});

test('jog formats relative and absolute commands', async () => {
  const { grbl, ctrl } = rig();
  const p1 = ctrl.jog({ x: 10, y: -2.5, feed: 3000 });
  grbl.tick();
  await p1;
  const p2 = ctrl.jog({ x: 5, absolute: true, feed: 500 });
  grbl.tick();
  await p2;
  assert.deepEqual(grbl.executed, ['$J=G91 G21 X10 Y-2.5 F3000', '$J=G90 G21 X5 F500']);
  assert.throws(() => ctrl.jog({}), /at least one axis/);
});

test('jogCancel sends the single realtime byte 0x85', () => {
  const { grbl, ctrl } = rig();
  ctrl.jogCancel();
  assert.deepEqual(grbl.realtime, ['\x85']);
});

test('home sends $H and resolves on ok', async () => {
  const { grbl, ctrl } = rig();
  const p = ctrl.home();
  grbl.tick();
  await p;
  assert.deepEqual(grbl.executed, ['$H']);
});

test('status reports update state and derive WPos from WCO', () => {
  const { grbl, ctrl } = rig();
  let last;
  ctrl.on('status', (s) => (last = s));
  grbl.onLine('<Idle|MPos:110.000,220.000,0.000|WCO:10.000,20.000,0.000>');
  assert.deepEqual(last.wpos, [100, 200, 0]);
  grbl.onLine('<Run|MPos:111.000,220.000,0.000>'); // WCO remembered from earlier report
  assert.deepEqual(ctrl.status.wpos, [101, 200, 0]);
  assert.equal(ctrl.status.state, 'Run');
});

test('? status request reaches the controller and the reply is parsed', () => {
  const { grbl, ctrl } = rig();
  ctrl.requestStatus();
  assert.deepEqual(grbl.realtime, ['?']);
  assert.equal(ctrl.status.state, 'Idle');
});

test('a job streams to completion and blocks manual commands meanwhile', () => {
  const { grbl, ctrl } = rig();
  let done = 0;
  ctrl.on('done', () => done++);
  ctrl.run(['G0 X1', 'G0 X2', 'G0 X3']);
  assert.throws(() => ctrl.command('$$'), /Busy/);
  while (grbl.tick());
  assert.equal(done, 1);
  assert.equal(grbl.overflowed, false);
});

test('cannot start a job while a command is pending', () => {
  const { ctrl } = rig();
  ctrl.command('$$').catch(() => {});
  assert.throws(() => ctrl.run(['G0 X1']), /Busy/);
});

test('soft reset rejects pending commands and clears the job', async () => {
  const { grbl, ctrl } = rig();
  const p = ctrl.command('$H');
  const assertion = assert.rejects(p, /controller reset/);
  ctrl.softReset();
  await assertion;
  assert.deepEqual(grbl.realtime, ['\x18']);
});

test('alarm lines are surfaced with a description', () => {
  const { grbl, ctrl, log } = rig();
  let alarm;
  ctrl.on('alarm', (a) => (alarm = a));
  grbl.onLine('ALARM:1');
  assert.equal(alarm, 'ALARM:1');
  assert.match(log.at(-1).text, /Hard limit/);
});

test('ANSI colour codes are stripped and ESP-IDF debug lines are logged as firmware noise', async () => {
  const { grbl, ctrl, log } = rig();
  const p = ctrl.command('$H');
  grbl.onLine('\x1b[0;31mE (249220) gpio: gpio_isr_handler_remove(480): not installed\x1b[0m');
  grbl.tick();
  assert.deepEqual(await p, []); // noise must not leak into the command's result lines
  const fw = log.find((l) => l.dir === 'fw');
  assert.ok(fw);
  assert.equal(fw.text.includes('\x1b'), false);
  assert.match(fw.text, /^E \(249220\) gpio:/);
});
