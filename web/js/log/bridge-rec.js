// Mirror the web recorder into the bridge app's native recording (data logging v2) over ws://127.0.0.1:8765/rec:
//   web → bridge  trip.begin {hdr, perf}   web.row {row}   clock.pong {ns, perf}   trip.end {summary, reason}
//   bridge → web  clock.ping {ns}          trip.ack {id, ns}
// The bridge stamps every row with its own monotonic clock; the pings let the Mac map performance.now() onto it.
export const BRIDGE_REC_URL = "ws://127.0.0.1:8765/rec";
const RECONNECT_MS = 5000, MAX_QUEUE = 2000;

export class BridgeRec {
  constructor({ url = BRIDGE_REC_URL, wsFactory = (u) => new WebSocket(u), perf = () => performance.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
    this.url = url; this.wsFactory = wsFactory; this.perf = perf; this.setTimer = setTimer; this.clearTimer = clearTimer;
    this.ws = null; this.open = false; this.hdr = null; this.queue = []; this.timer = null; this.tripId = null; this.pings = 0; this.onStatus = null;
  }

  /** Start mirroring a trip: connects (and reconnects while the trip lasts) and announces it with the header row.
   *  Called again on an engine-restart rotation: the open socket then carries a fresh trip.begin so the bridge splits too. */
  begin(hdr) {
    this.hdr = hdr; this.queue = []; this.tripId = null;
    if (this.open && this.ws) { this.ws.send(JSON.stringify({ type: "trip.begin", hdr, perf: this.perf(), resumed: false })); return; }
    this.connect();
  }

  /** Forward a recorder row (hdr rows are sent as trip.begin instead). */
  row(r) {
    if (!this.hdr || r.k === "hdr") return;
    this.send({ type: "web.row", row: r });
  }

  /** Close the trip on the bridge and stop reconnecting. Rows still queued are flushed first when the socket is open. */
  end(summary, reason = "disconnect") {
    if (this.hdr) this.send({ type: "trip.end", summary: summary ?? null, reason });
    this.hdr = null; this.queue = [];
    this.clearTimer(this.timer); this.timer = null;
    try { this.ws?.close(); } catch { /* ignore */ }
    this.ws = null; this.open = false;
  }

  connect() {
    if (!this.hdr || this.ws) return;
    let ws;
    try { ws = this.wsFactory(this.url); } catch { this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.open = true;
      ws.send(JSON.stringify({ type: "trip.begin", hdr: this.hdr, perf: this.perf(), resumed: this.tripId != null }));
      for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m));
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "clock.ping") { this.pings++; ws.send(JSON.stringify({ type: "clock.pong", ns: m.ns, perf: this.perf() })); }
      else if (m.type === "trip.ack") { this.tripId = m.id; this.onStatus?.(`bridge recording ${m.id}`); }
    };
    ws.onclose = ws.onerror = () => { if (this.ws !== ws) return; this.ws = null; this.open = false; this.retry(); };
  }

  retry() { if (!this.hdr || this.timer) return; this.timer = this.setTimer(() => { this.timer = null; this.connect(); }, RECONNECT_MS); }

  send(msg) {
    if (this.open && this.ws) { try { this.ws.send(JSON.stringify(msg)); return; } catch { /* queue below */ } }
    this.queue.push(msg);
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
  }
}
