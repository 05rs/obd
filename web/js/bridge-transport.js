// Transport over the OBD Bridge companion app: a WebSocket on localhost that pipes bytes to the Bluetooth adapter.
// Chrome treats ws://127.0.0.1 as a secure origin, so the HTTPS app may use it.
export const BRIDGE_URL = "ws://127.0.0.1:8765";
const CONNECT_TIMEOUT_MS = 4000;

export class BridgeTransport {
  /** `wsFactory` lets tests inject a fake WebSocket class. */
  constructor({ url = BRIDGE_URL, wsFactory = (u) => new WebSocket(u) } = {}) {
    this.url = url; this.wsFactory = wsFactory; this.ws = null; this._cb = null; this.onError = null; this._open = false;
  }
  static supported() { return typeof WebSocket !== "undefined"; }
  onData(cb) { this._cb = cb; }

  open() {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = this.wsFactory(this.url); } catch (err) { reject(bridgeError(err)); return; }
      ws.binaryType = "arraybuffer";
      const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } reject(bridgeError(new Error("timeout"))); }, CONNECT_TIMEOUT_MS);
      ws.onopen = () => { clearTimeout(timer); this._open = true; this.ws = ws; resolve(); };
      ws.onerror = () => { if (!this._open) { clearTimeout(timer); reject(bridgeError(new Error("refused"))); } else this.onError?.(new Error("bridge error")); };
      ws.onclose = (e) => { if (this._open) { this._open = false; this.onError?.(new Error(e?.reason || "bridge closed")); } };
      ws.onmessage = (e) => {
        const text = typeof e.data === "string" ? e.data : new TextDecoder("latin1").decode(new Uint8Array(e.data));
        this._cb?.(text);
      };
    });
  }

  async write(text) {
    if (!this._open) throw new Error("bridge closed");
    this.ws.send(text);
  }

  async close() {
    this._open = false;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null;
  }
}

/** True when the bridge app answers on localhost within `timeoutMs`. Opens and closes a probe socket. */
export function probeBridge({ url = BRIDGE_URL, timeoutMs = 1200, wsFactory = (u) => new WebSocket(u) } = {}) {
  return new Promise((resolve) => {
    let ws;
    try { ws = wsFactory(url); } catch { resolve(false); return; }
    const done = (ok) => { clearTimeout(timer); try { ws.close(); } catch { /* ignore */ } resolve(ok); };
    const timer = setTimeout(() => done(false), timeoutMs);
    ws.onopen = () => done(true);
    ws.onerror = () => done(false);
  });
}

const bridgeError = (err) => new Error(`OBD Bridge not reachable (${err.message}). Open the OBD Bridge app, tap Start bridge, then Connect again.`);
