// Hand finished trips to the OBD Bridge app over ws://127.0.0.1:8765/trips (never over "/", which pipes bytes to the
// ELM). Protocol: text `trip.put` {name, bytes, sha256, start, end, km} → binary chunks in order → text `trip.ack`
// {name, sha256, ok, pulled?}. A trip counts as bridged only when the ack carries the same hash.
import { buildTripFile, validFileName } from "./export.js";

export const BRIDGE_TRIPS_URL = "ws://127.0.0.1:8765/trips";
const CHUNK_BYTES = 256 * 1024, OPEN_TIMEOUT_MS = 4000, ACK_TIMEOUT_MS = 30_000;

export class BridgeTrips {
  constructor({ url = BRIDGE_TRIPS_URL, wsFactory = (u) => new WebSocket(u), chunkBytes = CHUNK_BYTES, ackTimeoutMs = ACK_TIMEOUT_MS } = {}) {
    this.url = url; this.wsFactory = wsFactory; this.chunkBytes = chunkBytes; this.ackTimeoutMs = ackTimeoutMs;
  }

  /** Send one built file {name, bytes, sha256, meta}. Resolves to the ack; rejects on refusal, timeout or hash mismatch. */
  send(file, meta = {}) {
    if (!validFileName(file.name)) return Promise.reject(new Error(`bad trip name ${file.name}`));
    return new Promise((resolve, reject) => {
      let ws, done = false;
      const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); try { ws?.close(); } catch { /* ignore */ } fn(v); };
      let timer = setTimeout(() => finish(reject, new Error("bridge did not answer")), OPEN_TIMEOUT_MS);
      try { ws = this.wsFactory(this.url); } catch (err) { finish(reject, err); return; }
      ws.binaryType = "arraybuffer";
      ws.onerror = () => finish(reject, new Error("bridge trips socket failed"));
      ws.onclose = () => finish(reject, new Error("bridge closed before acknowledging"));
      ws.onopen = () => {
        clearTimeout(timer); timer = setTimeout(() => finish(reject, new Error("bridge did not acknowledge the trip")), this.ackTimeoutMs);
        ws.send(JSON.stringify({ type: "trip.put", name: file.name, bytes: file.bytes.byteLength, sha256: file.sha256, ...meta }));
        for (let i = 0; i < file.bytes.byteLength; i += this.chunkBytes) ws.send(file.bytes.slice(i, i + this.chunkBytes));
      };
      ws.onmessage = (e) => {
        let ack; try { ack = JSON.parse(e.data); } catch { return; }
        if (ack.type !== "trip.ack" || ack.name !== file.name) return;
        if (ack.ok && ack.sha256 === file.sha256) finish(resolve, ack);
        else finish(reject, new Error(ack.error || (ack.ok ? "hash mismatch" : "bridge rejected the trip")));
      };
    });
  }
}

/** Every closed, not-yet-bridged trip, oldest first, one at a time. Stops at the first failure (the bridge is probably gone). */
export async function syncTripsToBridge(store, bridge, { onProgress = () => {}, markPulled = true } = {}) {
  const waiting = (await store.list()).filter((r) => !r.open && !r.bridged).sort((a, b) => a.start - b.start);
  let sent = 0, error = null;
  for (const rec of waiting) {
    try {
      const file = await buildTripFile(store, rec);
      const ack = await bridge.send(file, { start: rec.start, end: rec.end, km: rec.km });
      await store.patchIndex(rec.id, { bridged: true, pulled: markPulled && Boolean(ack.pulled) });
      sent++; onProgress({ sent, total: waiting.length, name: rec.name });
    } catch (err) { error = err.message; break; }
  }
  return { sent, waiting: waiting.length, error };
}
