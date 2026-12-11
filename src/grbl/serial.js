// Web Serial transport. Hardware-facing, so kept thin; the line splitting is
// separated out so it can be unit tested.

/** Accumulates chunks of text and yields complete, non-empty lines. */
export class LineSplitter {
  constructor() { this.buf = ''; }
  push(chunk) {
    this.buf += chunk;
    const parts = this.buf.split('\n');
    this.buf = parts.pop();
    return parts.map((l) => l.replace(/\r$/, '').trim()).filter(Boolean);
  }
}

export class WebSerialTransport {
  constructor({ baudRate = 115200 } = {}) {
    this.baudRate = baudRate;
    this.onLine = () => {};
    this.onClose = () => {};
    this.onError = () => {};
    this.port = null;
  }

  static get supported() {
    return typeof navigator !== 'undefined' && 'serial' in navigator;
  }

  async connect() {
    this.port = await navigator.serial.requestPort();
    await this.port.open({ baudRate: this.baudRate });
    this.writer = this.port.writable.getWriter();
    this.encoder = new TextEncoder();
    this.readDone = this.readLoop();
  }

  async readLoop() {
    const decoder = new TextDecoder();
    const splitter = new LineSplitter();
    this.reader = this.port.readable.getReader();
    try {
      for (;;) {
        const { value, done } = await this.reader.read();
        if (done) break;
        for (const line of splitter.push(decoder.decode(value, { stream: true }))) this.onLine(line);
      }
    } catch (e) {
      this.onError(e);
    } finally {
      this.reader.releaseLock();
      this.onClose();
    }
  }

  write(text) { return this.writer.write(this.encoder.encode(text)); }
  /** Send one raw byte (needed for realtime commands >= 0x80, e.g. jog cancel 0x85). */
  writeByte(b) { return this.writer.write(Uint8Array.of(b)); }

  async disconnect() {
    try { await this.reader?.cancel(); } catch {}
    await this.readDone;
    try { this.writer.releaseLock(); } catch {}
    try { await this.port.close(); } catch {}
    this.port = null;
  }
}
