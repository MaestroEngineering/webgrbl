import { GrblStreamer } from './streamer.js';
import { parseStatus, parseSettings, parseInfo, describeError, describeAlarm } from './parse.js';

export class GrblError extends Error {
  constructor(line, command) {
    super(describeError(line));
    this.code = line;
    this.command = command;
  }
}

const fmt = (n) => String(Number(n.toFixed(3)));

/**
 * High-level GRBL controller over a transport with:
 *   write(text), writeByte(byte), onLine = (line) => void
 * Manual commands return promises resolved on "ok" (with any lines received
 * in between, e.g. for $$). Jobs stream through GrblStreamer.
 */
export class GrblController {
  constructor(transport, { pollMs = 200 } = {}) {
    this.t = transport;
    this.pollMs = pollMs;
    this.listeners = {};
    this.pending = [];
    this.status = null;
    this.wco = [0, 0, 0];
    this.pollTimer = null;
    this.streamer = new GrblStreamer({
      write: (d) => this.t.write(d),
      onProgress: (p) => this.emit('progress', p),
      onError: (e) => this.emit('streamError', e),
      onDone: () => this.emit('done'),
    });
    this.t.onLine = (l) => this.handleLine(l);
  }

  on(event, fn) { (this.listeners[event] ||= []).push(fn); }
  emit(event, data) { for (const fn of this.listeners[event] ?? []) fn(data); }
  log(dir, text) { this.emit('line', { dir, text }); }

  handleLine(line) {
    line = line.replace(/\x1b\[[0-9;]*m/g, ''); // strip ANSI colour codes
    // ESP-IDF debug output interleaved on the serial line, e.g. "E (249220) gpio: ..."
    if (/^[EWIDV] \(\d+\) \S+:/.test(line)) { this.log('fw', line); return; }
    const status = parseStatus(line);
    if (status) {
      this.lastRawStatus = line;
      this.applyStatus(status);
      this.emit('status', this.status);
      return;
    }
    if (/^(ok|error:\d+)$/.test(line)) {
      if (this.streamer.inFlight.length > 0) { // ack belongs to the running/draining job
        this.log('rx', line.startsWith('error') ? describeError(line) : line);
        this.streamer.handleLine(line);
        return;
      }
      this.log('rx', line.startsWith('error') ? describeError(line) : line);
      const p = this.pending.shift();
      if (!p) return;
      if (line === 'ok') p.resolve(p.lines);
      else p.reject(new GrblError(line, p.cmd));
      return;
    }
    if (/^ALARM:\d+/.test(line)) {
      this.log('rx', describeAlarm(line));
      this.emit('alarm', line);
      return;
    }
    this.log('rx', line);
    if (/^Grbl /.test(line)) { this.rejectPending('controller reset'); this.emit('reset', line); return; }
    this.pending[0]?.lines.push(line);
  }

  applyStatus(s) {
    if (s.wco) this.wco = s.wco;
    if (s.mpos && !s.wpos) s.wpos = s.mpos.map((v, i) => v - this.wco[i]);
    else if (s.wpos && !s.mpos) s.mpos = s.wpos.map((v, i) => v + this.wco[i]);
    this.status = s;
  }

  rejectPending(reason) {
    for (const p of this.pending.splice(0)) p.reject(new Error(reason));
  }

  /** Send one command and wait for ok. Rejects on error:N. */
  command(cmd) {
    if (this.streamer.running) throw new Error('Busy: a job is streaming');
    return new Promise((resolve, reject) => {
      this.pending.push({ cmd, resolve, reject, lines: [] });
      this.log('tx', cmd);
      this.t.write(cmd + '\n');
    });
  }

  // --- queries -----------------------------------------------------------
  async readSettings() { return parseSettings(await this.command('$$')); }
  async readInfo() { return parseInfo(await this.command('$I')); }
  requestStatus() { this.t.write('?'); }
  startPolling() { this.stopPolling(); this.pollTimer = setInterval(() => this.requestStatus(), this.pollMs); }
  stopPolling() { if (this.pollTimer) clearInterval(this.pollTimer); this.pollTimer = null; }

  // --- machine control ---------------------------------------------------
  home() { return this.command('$H'); }
  unlock() { return this.command('$X'); }

  /** Jog by (relative, default) or to (absolute) the given axes. Feed in mm/min. */
  jog({ x, y, z, feed = 1000, absolute = false }) {
    const axes = Object.entries({ X: x, Y: y, Z: z })
      .filter(([, v]) => v !== undefined)
      .map(([a, v]) => `${a}${fmt(v)}`);
    if (!axes.length) throw new Error('jog needs at least one axis');
    return this.command(`$J=${absolute ? 'G90' : 'G91'} G21 ${axes.join(' ')} F${fmt(feed)}`);
  }
  jogCancel() { this.log('tx', '[jog cancel]'); this.t.writeByte(0x85); }

  feedHold() { this.log('tx', '[hold !]'); this.streamer.hold(); }
  cycleStart() { this.log('tx', '[resume ~]'); this.streamer.resume(); }
  softReset() {
    this.log('tx', '[reset Ctrl-X]');
    this.t.write('\x18');
    this.streamer.reset();
    this.rejectPending('controller reset');
  }

  // --- jobs --------------------------------------------------------------
  run(lines) {
    if (this.pending.length) throw new Error('Busy: a command is in progress');
    const n = this.streamer.load(lines);
    this.streamer.start();
    return n;
  }
}
