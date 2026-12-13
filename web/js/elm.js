// ELM327 link over an abstract transport: one command in flight, framed on the '>' prompt.
// Transports: WebSerialTransport (Chrome Android ≥138, Bluetooth RFCOMM) or FakeElmTransport.

export const INIT_COMMANDS = ["ATZ", "ATE0", "ATL0", "ATH0", "ATAT2", "ATST32", "ATSP0"];
export const SPP_UUID = "00001101-0000-1000-8000-00805f9b34fb";
const DEFAULT_TIMEOUT_MS = 4000;

export class ElmLink {
  constructor(transport, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    this.t = transport;
    this.timeoutMs = timeoutMs;
    this.ident = "";
    this.protocol = "";
    this.onDrop = null;
    this.rawLog = [];
    this._queue = Promise.resolve();
    this._buf = "";
    this._pending = null;
    this._dropped = false;
  }

  async open() {
    this.t.onData((chunk) => this._onData(chunk));
    await this.t.open();
  }

  async close() {
    await this.t.close();
  }

  _onData(chunk) {
    this._buf += chunk;
    const idx = this._buf.indexOf(">");
    if (idx < 0 || !this._pending) return;
    const raw = this._buf.slice(0, idx);
    this._buf = this._buf.slice(idx + 1);
    const { cmd, resolve, timer } = this._pending;
    clearTimeout(timer);
    this._pending = null;
    resolve(cleanReply(raw, cmd));
  }

  /** Send one command; resolves to the reply text ("" on timeout). Rejects if the transport fails. */
  send(cmd, { timeoutMs = this.timeoutMs } = {}) {
    const run = () => new Promise((resolve, reject) => {
      if (this._dropped) return reject(new Error("link dropped"));
      this._buf = "";
      const timer = setTimeout(() => {
        if (this._pending?.cmd === cmd) { this._pending = null; this._log(cmd, ""); resolve(""); }
      }, timeoutMs);
      this._pending = { cmd, resolve: (r) => { this._log(cmd, r); resolve(r); }, timer };
      this.t.write(cmd + "\r").catch((err) => {
        clearTimeout(timer);
        this._pending = null;
        this._drop(err);
        reject(err);
      });
    });
    const p = this._queue.then(run, run);
    this._queue = p.catch(() => {});
    return p;
  }

  async initialise() {
    for (const cmd of INIT_COMMANDS) {
      const reply = await this.send(cmd);
      if (cmd === "ATZ") this.ident = reply.replace(/^ATZ/, "").trim();
    }
    const first = await this.send("0100");
    if (!first.replace(/\s+/g, " ").includes("41 00")) {
      throw new Error(`ECU did not answer 0100 (got "${first}"). Ignition on?`);
    }
    this.protocol = await this.send("ATDPN");
  }

  _log(cmd, reply) {
    this.rawLog.push({ t: Date.now(), cmd, reply });
    if (this.rawLog.length > 200) this.rawLog.shift();
  }

  _drop(err) {
    if (this._dropped) return;
    this._dropped = true;
    this.onDrop?.(err);
  }
}

export function cleanReply(raw, cmd) {
  let s = raw.replace(/\0/g, "").replace(/\r/g, " ").replace(/\s+/g, " ").trim();
  if (s.toUpperCase().startsWith(cmd.toUpperCase())) s = s.slice(cmd.length).trim(); // echo
  return s;
}

/** Web Serial transport (Bluetooth RFCOMM on Android Chrome ≥138, any serial on desktop). */
export class WebSerialTransport {
  constructor(port) { this.port = port; this._cb = null; this._reader = null; this._writer = null; this._alive = false; }
  static supported() { return typeof navigator !== "undefined" && "serial" in navigator; }
  static async request() {
    // No `filters`: many ELM327 clones do not advertise a proper SPP service record, and a filtered picker then shows
    // "No compatible devices found". Listing all paired serial devices lets the user pick "OBDII" by name.
    const port = await navigator.serial.requestPort({ allowedBluetoothServiceClassIds: [SPP_UUID] });
    return new WebSerialTransport(port);
  }
  static async remembered() {
    const ports = await navigator.serial.getPorts();
    return ports.length ? new WebSerialTransport(ports[0]) : null;
  }
  onData(cb) { this._cb = cb; }
  async open() {
    await this.port.open({ baudRate: 38400 });
    this._writer = this.port.writable.getWriter();
    this._alive = true;
    this._readLoop();
  }
  async _readLoop() {
    const dec = new TextDecoder();
    while (this._alive && this.port.readable) {
      this._reader = this.port.readable.getReader();
      try {
        for (;;) {
          const { value, done } = await this._reader.read();
          if (done) break;
          if (value) this._cb?.(dec.decode(value));
        }
      } catch (err) {
        this.onError?.(err);
        break;
      } finally {
        this._reader.releaseLock();
      }
    }
  }
  async write(text) {
    if (!this._alive) throw new Error("port closed");
    await this._writer.write(new TextEncoder().encode(text));
  }
  async close() {
    this._alive = false;
    try { await this._reader?.cancel(); } catch { /* already closed */ }
    try { this._writer?.releaseLock(); } catch { /* ignore */ }
    try { await this.port.close(); } catch { /* ignore */ }
  }
}
