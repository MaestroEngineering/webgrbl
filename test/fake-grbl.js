// Minimal GRBL 1.1 emulator for tests: models the 127-byte RX buffer, ok/error
// replies, realtime commands and status reports. Time is manual: call tick() to
// let the "planner" consume one buffered line.

export class FakeGrbl {
  constructor({ rxBuffer = 127, badPattern = /\bBAD\b/ } = {}) {
    this.rxBuffer = rxBuffer;
    this.badPattern = badPattern;
    this.partial = '';
    this.queue = []; // complete lines waiting to be executed
    this.executed = [];
    this.realtime = []; // realtime bytes received, in order
    this.overflowed = false;
    this.maxBuffered = 0;
    this.state = 'Idle';
    this.settings = { 22: 1, 30: 1000, 32: 1, 130: 400, 131: 415, 132: 0 };
    this.onLine = () => {};
  }

  /** Bytes currently occupying the RX buffer. */
  get buffered() {
    return this.queue.reduce((n, l) => n + l.length + 1, 0) + this.partial.length;
  }

  write(data) {
    for (const ch of data) {
      if (ch === '?' || ch === '!' || ch === '~' || ch === '\x18' || ch === '\x85') {
        this.realtime.push(ch);
        if (ch === '?') this.onLine(`<${this.state}|MPos:0.000,0.000,0.000|FS:0,0>`);
        if (ch === '!') this.state = 'Hold:0';
        if (ch === '~') this.state = this.queue.length ? 'Run' : 'Idle';
        if (ch === '\x18') {
          this.queue = [];
          this.partial = '';
          this.state = 'Idle';
          this.onLine("Grbl 1.1h ['$' for help]");
        }
        continue;
      }
      if (ch === '\n') {
        if (this.partial.trim()) this.queue.push(this.partial);
        this.partial = '';
      } else if (ch !== '\r') {
        this.partial += ch;
      }
      this.maxBuffered = Math.max(this.maxBuffered, this.buffered);
      if (this.buffered > this.rxBuffer) this.overflowed = true;
    }
  }

  /** Execute one buffered line. Returns false if nothing to do. */
  tick() {
    if (this.state.startsWith('Hold')) return false;
    const line = this.queue.shift();
    if (line === undefined) return false;
    this.executed.push(line);
    if (line === '$$') {
      for (const [k, v] of Object.entries(this.settings)) this.onLine(`$${k}=${v}`);
      this.onLine('ok');
      return true;
    }
    if (line === '$I') {
      this.onLine('[VER:1.1h.20190825:Fake]');
      this.onLine('[OPT:V,15,128]');
      this.onLine('ok');
      return true;
    }
    this.onLine(this.badPattern.test(line) ? 'error:20' : 'ok');
    return true;
  }
}
