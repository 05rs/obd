// Turn a stored trip into a gzipped JSON Lines file and hand it to the share sheet (or download it).
import { TRIP_NAME_RE } from "./rows.js";

export const fileName = (rec) => `${rec.name}.jsonl.gz`;
export const validFileName = (name) => TRIP_NAME_RE.test(name);

export async function gzipBytes(text) {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
export async function gunzipText(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}
export async function sha256Hex(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** {name, bytes, sha256, rows} for one trip; labels added after the drive are included. */
export async function buildTripFile(store, rec) {
  const text = await store.readText(rec.id);
  if (!text) throw new Error("This trip has no data on the phone any more.");
  const bytes = await gzipBytes(text);
  return { name: fileName(rec), bytes, sha256: await sha256Hex(bytes), rows: text.split("\n").length - 1 };
}

/** Android share sheet when it accepts files, else a download. Returns "shared" | "downloaded". */
export async function deliver(file, { nav = globalThis.navigator, doc = globalThis.document, share = true } = {}) {
  const blob = new Blob([file.bytes], { type: "application/gzip" });
  if (share && nav?.canShare && typeof File !== "undefined") {
    const f = new File([blob], file.name, { type: "application/gzip" });
    if (nav.canShare({ files: [f] })) {
      try { await nav.share({ files: [f], title: file.name }); return "shared"; }
      catch (err) { if (err?.name === "AbortError") throw err; /* fall through to download */ }
    }
  }
  const url = URL.createObjectURL(blob), a = doc.createElement("a");
  a.href = url; a.download = file.name; doc.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return "downloaded";
}
