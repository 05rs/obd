package dev.obddrive.bridge.rec

import android.content.Context
import android.os.SystemClock
import dev.obddrive.bridge.TripStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread

/**
 * Bridge-side trip recording (data logging v2, phase 1). One folder per trip under filesDir/trips/<id>/ with
 * manifest.json, 5-minute segments and end.json. Every row carries `ns` = elapsedRealtimeNanos. Rows come from the
 * ELM tap, the sensor streams and the web app (`web` rows). Each trip owns its queue, counters and writer thread, so
 * ending one trip and beginning the next never mixes their data; the trip is registered in TripStore when it ends.
 */
class TripRecorder(private val context: Context, private val store: TripStore, private val bridgeVersion: String) {
    companion object {
        const val SCHEMA = 3
        const val IMU_BLOCK = 100              // samples per binary block (~1 s at 100 Hz)
        const val IMU_BLOCK_MAX_NS = 1_500_000_000L   // int32 deltas: a block must span well under 2.1 s
        const val UTC_EVERY_MS = 60_000L
        const val QUEUE_CAP = 50_000
        val NAME_RE = Regex("^trip-\\d{8}-\\d{4}(-\\d+)?$")
        fun ns(): Long = SystemClock.elapsedRealtimeNanos()
    }

    private sealed interface Msg {
        class Row(val line: String) : Msg
        class Imu(val block: ByteArray) : Msg
        class End(val summary: JSONObject?, val reason: String) : Msg
    }

    /** Everything that belongs to one trip. */
    private class Trip(val name: String, val dir: File, val startNs: Long, val startWallMs: Long, val manifest: JSONObject) {
        val queue = LinkedBlockingQueue<Msg>(QUEUE_CAP)
        val counts = HashMap<String, Long>()
        val lastNs = HashMap<String, Long>()
        val maxGapNs = HashMap<String, Long>()
        val imuBuf = ArrayList<ImuEncoder.Sample>(IMU_BLOCK)
        @Volatile var lastUtcMs = 0L
        @Volatile var ended = false
        var writer: Thread? = null
        fun count(stream: String, t: Long) = synchronized(counts) {
            counts[stream] = (counts[stream] ?: 0L) + 1
            lastNs[stream]?.let { prev -> val gap = t - prev; if (gap > (maxGapNs[stream] ?: 0L)) maxGapNs[stream] = gap }
            lastNs[stream] = t
        }
    }

    private val root = File(context.filesDir, "trips").apply { mkdirs() }
    @Volatile private var current: Trip? = null
    val id: String? get() = current?.name
    val active: Boolean get() = current != null
    var onStatus: ((String) -> Unit)? = null
    /** Called on the writer thread once a trip folder is sealed and registered. */
    var onEnded: ((String) -> Unit)? = null

    /** Seal partial segments of trips that were being written when the app died, list their segments, register them. */
    @Synchronized
    fun recoverPartials() {
        val live = current?.name
        val dirs = root.listFiles { f -> f.isDirectory && NAME_RE.matches(f.name) } ?: return
        for (d in dirs) {
            if (d.name == live) continue
            val m = runCatching { JSONObject(File(d, "manifest.json").readText()) }.getOrNull() ?: continue
            if (!m.isNull("ended_ns") && File(d, "end.json").exists()) continue
            val recovered = SegmentWriter.recover(d)
            val segs = JSONArray()
            val listed = HashSet<String>()
            m.optJSONArray("segments")?.let { old -> for (i in 0 until old.length()) { segs.put(old.getJSONObject(i)); listed.add(old.getJSONObject(i).optString("name")) } }
            recovered.forEach { segs.put(sealedJson(it)); listed.add(it.name) }
            // segments sealed by rotation before the crash are only in the manifest at trip end: list them now
            (d.listFiles { f -> f.isFile && f.name.startsWith("seg-") && f.name.endsWith(".gz") && f.name !in listed } ?: emptyArray()).sortedBy { it.name }
                .forEach { f -> segs.put(JSONObject().put("name", f.name).put("bytes", f.length()).put("sha256", TripStore.sha256(f)).put("rows", -1).put("recovered", false)) }
            m.put("segments", segs).put("recovered", true).put("ended_ns", JSONObject.NULL)
            File(d, "manifest.json").writeText(m.toString())
            File(d, "end.json").writeText(JSONObject().put("reason", "recovered").put("recovered", true).toString())
            store.addFolder(d, m)
        }
    }

    /** Start a trip. `hdr` is the web app's header row (settings, VIN, PIDs); `webPerf` its performance.now() at begin. */
    @Synchronized
    fun begin(hdr: JSONObject?, webPerf: Double?): String {
        if (active) end(null, "restart")
        val startNs = ns(); val startWallMs = System.currentTimeMillis()
        val name = uniqueName(TripStore.tripName(startWallMs))
        val d = File(root, name).apply { mkdirs() }
        val manifest = JSONObject()
            .put("schema", SCHEMA).put("id", name).put("bridge", bridgeVersion)
            .put("started_ns", startNs).put("started_utc_ms", startWallMs)
            .put("web_hdr", hdr ?: JSONObject.NULL).put("web_perf_at_begin", webPerf ?: JSONObject.NULL)
            .put("vin", hdr?.optString("vin") ?: JSONObject.NULL)
            .put("segments", JSONArray()).put("streams", JSONObject())
        File(d, "manifest.json").writeText(manifest.toString())
        val trip = Trip(name, d, startNs, startWallMs, manifest)
        trip.writer = thread(name = "obd-rec-writer") { writerLoop(trip) }
        current = trip
        row("utc", JSONObject().put("wall_ms", startWallMs))
        onStatus?.invoke("Recording $name")
        return name
    }

    private fun uniqueName(base: String): String {
        var n = base; var i = 2
        while (File(root, n).exists() || store.get("$n.jsonl.gz") != null) n = "$base-${i++}"
        return n
    }

    /** Append a JSON row to a stream; `ns` is added when the producer did not set one. Dropped when no trip is open. */
    fun row(stream: String, obj: JSONObject, nsOverride: Long? = null) {
        val trip = current ?: return
        if (trip.ended) return
        val t = nsOverride ?: (if (obj.has("ns")) obj.getLong("ns") else ns())
        obj.put("s", stream); if (!obj.has("ns")) obj.put("ns", t)
        trip.queue.offer(Msg.Row(obj.toString() + "\n"))
        trip.count(stream, t)
        val wall = System.currentTimeMillis()
        if (stream != "utc" && wall - trip.lastUtcMs >= UTC_EVERY_MS) { trip.lastUtcMs = wall; row("utc", JSONObject().put("wall_ms", wall)) }
    }

    /** One fused motion sample (accelerometer event with the latest gyro and quaternion). Blocks are emitted every 100. */
    fun imu(sample: ImuEncoder.Sample) {
        val trip = current ?: return
        if (trip.ended) return
        var block: ByteArray? = null
        synchronized(trip.imuBuf) {
            val buf = trip.imuBuf
            if (buf.isNotEmpty() && sample.ns - buf.first().ns > IMU_BLOCK_MAX_NS) { block = ImuEncoder.encode(buf); buf.clear() }   // sensor stall: close the block first
            buf.add(sample)
            if (buf.size >= IMU_BLOCK) { val b = ImuEncoder.encode(buf); buf.clear(); block = block?.plus(b) ?: b }
        }
        block?.let { trip.queue.offer(Msg.Imu(it)) }
        trip.count("imu", sample.ns)
    }

    /**
     * Close the trip: the writer seals the segments, writes end.json and registers the folder, on its own thread.
     * Returns at once (pass `joinMs` to wait a little, e.g. when the service is being destroyed).
     */
    @Synchronized
    fun end(summary: JSONObject?, reason: String, joinMs: Long = 0) {
        val trip = current ?: return
        trip.ended = true
        current = null
        val leftover = synchronized(trip.imuBuf) { if (trip.imuBuf.isNotEmpty()) ImuEncoder.encode(trip.imuBuf).also { trip.imuBuf.clear() } else null }
        leftover?.let { trip.queue.offer(Msg.Imu(it)) }
        if (!trip.queue.offer(Msg.End(summary, reason))) { trip.queue.clear(); trip.queue.offer(Msg.End(summary, reason)) }
        if (joinMs > 0) runCatching { trip.writer?.join(joinMs) }
        onStatus?.invoke("Trip ended ($reason) · ${trip.name}")
    }

    private fun writerLoop(trip: Trip) {
        val seg = SegmentWriter(trip.dir)
        if (runCatching { seg.open(System.currentTimeMillis()) }.isFailure) { onStatus?.invoke("Recording failed to open a segment"); trip.ended = true; return }
        while (true) {
            val msg = trip.queue.poll(1, TimeUnit.SECONDS)
            val now = System.currentTimeMillis()
            when (msg) {
                null -> {}
                is Msg.Row -> runCatching { seg.writeRow(msg.line, now) }
                is Msg.Imu -> runCatching { seg.writeImu(msg.block, now) }
                is Msg.End -> { runCatching { finish(trip, seg, msg) }; return }
            }
        }
    }

    private fun finish(trip: Trip, seg: SegmentWriter, endMsg: Msg.End) {
        runCatching { seg.close() }
        val endNs = ns()
        val durationS = (endNs - trip.startNs) / 1e9
        val segs = JSONArray(); seg.sealed.forEach { segs.put(sealedJson(it)) }
        val streams = JSONObject()
        val expectedHz = mapOf("imu" to 100.0, "baro" to 10.0, "device" to 0.1, "fix" to 1.0)
        synchronized(trip.counts) {
            for ((s, n) in trip.counts) {
                val exp = expectedHz[s]?.let { Math.round(it * durationS) }
                streams.put(s, JSONObject().put("actual", n).put("expected", exp ?: JSONObject.NULL)
                    .put("longest_gap_ms", (trip.maxGapNs[s] ?: 0L) / 1_000_000)
                    .put("median_hz", if (durationS > 0) Math.round(n / durationS * 10) / 10.0 else JSONObject.NULL))
            }
        }
        val quality = qualityScore(streams, expectedHz.keys)
        val m = trip.manifest.put("segments", segs).put("ended_ns", endNs).put("ended_utc_ms", System.currentTimeMillis()).put("streams", streams).put("quality", quality)
        File(trip.dir, "manifest.json").writeText(m.toString())
        File(trip.dir, "end.json").writeText(JSONObject().put("reason", endMsg.reason).put("duration_s", Math.round(durationS))
            .put("streams", streams).put("quality", quality).put("web_summary", endMsg.summary ?: JSONObject.NULL).toString())
        store.addFolder(trip.dir, m)
        onEnded?.invoke(trip.name)
    }

    /** 0–100: mean of actual/expected over the rate-based streams that produced anything, minus 10 per stream that never did. */
    private fun qualityScore(streams: JSONObject, rateStreams: Set<String>): Int {
        var sum = 0.0; var n = 0; var missing = 0
        for (s in rateStreams) {
            val o = streams.optJSONObject(s)
            val exp = o?.optLong("expected", 0L) ?: 0L
            if (o == null || o.optLong("actual") == 0L) { missing++; continue }
            if (exp > 0) { sum += minOf(1.0, o.optLong("actual").toDouble() / exp); n++ }
        }
        val base = if (n > 0) sum / n * 100 else 50.0
        return (base - 10 * missing).toInt().coerceIn(0, 100)
    }

    private fun sealedJson(s: SegmentWriter.Companion.Sealed) = JSONObject().put("name", s.name).put("bytes", s.bytes).put("sha256", s.sha256).put("rows", s.rows).put("recovered", s.recovered)
}
