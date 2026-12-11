// Character-counting GRBL streamer.
// Keeps the sum of bytes of un-acknowledged lines at or below the controller's
// RX buffer (127 bytes on GRBL 1.1), so the planner never starves and the
// buffer never overflows. Transport-agnostic: give it a write(string) function
// and feed every received line to handleLine().

export const GRBL_RX_BUFFER = 127;

/** Strip comments and whitespace; drop empty lines. */
export function sanitizeLines(lines) {
  const out = [];
  for (const raw of lines) {
    const line = raw
      .replace(/\([^)]*\)/g, '')
      .replace(/;.*$/, '')
      .trim();
    if (line) out.push(line);
  }
  return out;
}

export class GrblStreamer {
  /**
   * @param {object} opts
   * @param {(data: string) => void} opts.write  send raw text to the controller
   * @param {number} [opts.bufferSize]            controller RX buffer in bytes
   * @param {boolean} [opts.haltOnError]          stop sending after error:N
   * @param {(p: {acked: number, total: number}) => void} [opts.onProgress]
   * @param {(e: {line: string, index: number, message: string}) => void} [opts.onError]
   * @param {() => void} [opts.onDone]
   */
  constructor({ write, bufferSize = GRBL_RX_BUFFER, haltOnError = true, onProgress, onError, onDone }) {
    this.write = write;
    this.bufferSize = bufferSize;
    this.haltOnError = haltOnError;
    this.onProgress = onProgress;
    this.onError = onError;
    this.onDone = onDone;
    this.reset();
  }

  reset() {
    this.lines = [];
    this.next = 0; // index of next line to send
    this.acked = 0;
    this.inFlight = []; // byte length of each sent, un-acked line
    this.inFlightBytes = 0;
    this.running = false;
    this.held = false;
    this.halted = false;
  }

  load(rawLines) {
    this.reset();
    this.lines = sanitizeLines(rawLines);
    for (const l of this.lines) {
      if (l.length + 1 > this.bufferSize) {
        throw new Error(`Line exceeds controller buffer (${l.length + 1} > ${this.bufferSize}): ${l}`);
      }
    }
    return this.lines.length;
  }

  get total() { return this.lines.length; }
  get finished() { return this.acked >= this.lines.length && this.lines.length > 0; }

  start() {
    if (this.running) return;
    this.running = true;
    this.pump();
  }

  /** Feed hold. Motion decelerates; the stream keeps its buffered state. */
  hold() { this.held = true; this.write('!'); }

  /** Cycle start / resume. */
  resume() { this.held = false; this.write('~'); this.pump(); }

  /** Abort: soft reset (Ctrl-X). Clears everything in flight. */
  abort() {
    this.write('\x18');
    this.reset();
  }

  pump() {
    if (!this.running || this.halted) return;
    while (this.next < this.lines.length) {
      const line = this.lines[this.next];
      const len = line.length + 1; // + '\n'
      if (this.inFlightBytes + len > this.bufferSize) break;
      this.write(line + '\n');
      this.inFlight.push(len);
      this.inFlightBytes += len;
      this.next++;
    }
  }

  /** Call for every complete line received from the controller. */
  handleLine(line) {
    const isOk = line === 'ok';
    const isErr = line.startsWith('error:');
    if (!isOk && !isErr) return false; // status reports, alarms, messages: not ours
    if (!this.inFlight.length) return true; // stray ack (e.g. from a manual command)

    const len = this.inFlight.shift();
    this.inFlightBytes -= len;
    const index = this.acked;
    this.acked++;

    if (isErr) {
      this.onError?.({ line: this.lines[index], index, message: line });
      if (this.haltOnError) {
        this.halted = true;
        this.running = false;
      }
    }
    // After a halt the controller still acks lines already in its buffer.
    // Keep the byte accounting right, but never report progress or completion.
    if (this.halted) return true;
    this.onProgress?.({ acked: this.acked, total: this.total });
    if (this.finished) {
      this.running = false;
      this.onDone?.();
    } else {
      this.pump();
    }
    return true;
  }
}
