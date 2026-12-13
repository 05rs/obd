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
 * ELM tap, the sensor streams and the web app (`web` rows) and are written by one thread; the trip is registered
 * in TripStore when it ends so the sync window can hand the folder to the computer.
 */
class TripRecorder(private val context: Context, private val store: TripStore, private val bridgeVersion: String) {
    companion object {
        const val SCHEMA = 3
        const val IMU_BLOCK = 100          // samples per binary block (~1 s at 100 Hz)
        const val UTC_EVERY_MS = 60_000L
        val NAME_RE = Regex("^trip-\\d{8}-\\d{4}(-\\d+)?$")
        fun ns(): Long = SystemClock.elapsedRealtimeNanos()
    }

    private sealed interface Msg {
        class Row(val line: String) : Msg
        class Imu(val block: ByteArray) : Msg
        class End(val summary: JSONObject?, val reason: String) : Msg
    }

    private val root = File(context.filesDir, "trips").apply { mkdirs() }
    private val queue = LinkedBlockingQueue<Msg>()
    private var writer: Thread? = null
    private val counts = HashMap<String, Long>()
    private val lastNs = HashMap<String, Long>()
    private val maxGapNs = HashMap<String, Long>()
    private val imuBuf = ArrayList<ImuEncoder.Sample>(IMU_BLOCK)
    @Volatile var id: String? = null
        private set
    @Volatile private var dir: File? = null
    private var startNs = 0L
    private var startWallMs = 0L
    private var manifest: JSONObject? = null
    private var lastUtcMs = 0L
    val active: Boolean get() = id != null
    var onStatus: ((String) -> Unit)? = null

    /** Seal partial segments of trips that were being written when the app died, and register those folders. */
    @Synchronized
    fun recoverPartials() {
        val dirs = root.listFiles { f -> f.isDirectory && NAME_RE.matches(f.name) } ?: return
        for (d in dirs) {
            val m = runCatching { JSONObject(File(d, "manifest.json").readText()) }.getOrNull() ?: continue
            if (m.has("ended_ns") && File(d, "end.json").exists()) continue
            val recovered = SegmentWriter.recover(d)
            val segs = m.optJSONArray("segments") ?: JSONArray()
            recovered.forEach { segs.put(sealedJson(it)) }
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
        startNs = ns(); startWallMs = System.currentTimeMillis()
        val name = uniqueName(TripStore.tripName(startWallMs))
        val d = File(root, name).apply { mkdirs() }
        dir = d; id = name
        counts.clear(); lastNs.clear(); maxGapNs.clear(); imuBuf.clear(); lastUtcMs = 0L
        manifest = JSONObject()
            .put("schema", SCHEMA).put("id", name).put("bridge", bridgeVersion)
            .put("started_ns", startNs).put("started_utc_ms", startWallMs)
            .put("web_hdr", hdr ?: JSONObject.NULL).put("web_perf_at_begin", webPerf ?: JSONObject.NULL)
            .put("vin", hdr?.optString("vin") ?: JSONObject.NULL)
            .put("segments", JSONArray()).put("streams", JSONObject())
        File(d, "manifest.json").writeText(manifest.toString())
        writer = thread(name = "obd-rec-writer") { writerLoop(d) }
        row("utc", JSONObject().put("wall_ms", startWallMs))
        onStatus?.invoke("Recording $name")
        return name
    }

    private fun uniqueName(base: String): String {
        var n = base; var i = 2
        while (File(root, n).exists() || store.get("$n.jsonl.gz") != null) n = "$base-${i++}"
        return n
    }

    /** Append a JSON row to a stream; `ns` is added when the producer did not set one. */
    fun row(stream: String, obj: JSONObject, nsOverride: Long? = null) {
        if (!active) return
        val t = nsOverride ?: (if (obj.has("ns")) obj.getLong("ns") else ns())
        obj.put("s", stream); if (!obj.has("ns")) obj.put("ns", t)
        queue.offer(Msg.Row(obj.toString() + "\n"))
        synchronized(counts) {
            counts[stream] = (counts[stream] ?: 0L) + 1
            lastNs[stream]?.let { prev -> val gap = t - prev; if (gap > (maxGapNs[stream] ?: 0L)) maxGapNs[stream] = gap }
            lastNs[stream] = t
        }
        val wall = System.currentTimeMillis()
        if (stream != "utc" && wall - lastUtcMs >= UTC_EVERY_MS) { lastUtcMs = wall; row("utc", JSONObject().put("wall_ms", wall)) }
    }

    /** One fused motion sample (accelerometer event with the latest gyro and quaternion). Blocks are emitted every 100. */
    fun imu(sample: ImuEncoder.Sample) {
        if (!active) return
        var block: ByteArray? = null
        synchronized(imuBuf) {
            imuBuf.add(sample)
            // int32 deltas: a block must span under 2 s even when the sensor stalls
            if (imuBuf.size >= IMU_BLOCK || sample.ns - imuBuf.first().ns > 1_500_000_000L) { block = ImuEncoder.encode(imuBuf); imuBuf.clear() }
        }
        block?.let { queue.offer(Msg.Imu(it)) }
        synchronized(counts) {
            counts["imu"] = (counts["imu"] ?: 0L) + 1
            lastNs["imu"]?.let { prev -> val gap = sample.ns - prev; if (gap > (maxGapNs["imu"] ?: 0L)) maxGapNs["imu"] = gap }
            lastNs["imu"] = sample.ns
        }
    }

    /** Close the trip: flush, seal segments, write end.json with per-stream counts, register the folder for sync. */
    @Synchronized
    fun end(summary: JSONObject?, reason: String) {
        val w = writer ?: return
        val leftover = synchronized(imuBuf) { if (imuBuf.isNotEmpty()) ImuEncoder.encode(imuBuf).also { imuBuf.clear() } else null }
        leftover?.let { queue.offer(Msg.Imu(it)) }
        queue.offer(Msg.End(summary, reason))
        w.join(15_000)
        writer = null
        val name = id
        id = null; dir = null
        onStatus?.invoke("Trip ended ($reason)${name?.let { " · $it" } ?: ""}")
    }

    private fun writerLoop(d: File) {
        val seg = SegmentWriter(d)
        seg.open(System.currentTimeMillis())
        while (true) {
            val msg = queue.poll(1, TimeUnit.SECONDS)
            val now = System.currentTimeMillis()
            when (msg) {
                null -> {}
                is Msg.Row -> runCatching { seg.writeRow(msg.line, now) }
                is Msg.Imu -> runCatching { seg.writeImu(msg.block, now) }
                is Msg.End -> { finish(d, seg, msg); return }
            }
        }
    }

    private fun finish(d: File, seg: SegmentWriter, endMsg: Msg.End) {
        runCatching { seg.close() }
        val endNs = ns()
        val durationS = (endNs - startNs) / 1e9
        val m = manifest ?: JSONObject()
        val segs = JSONArray(); seg.sealed.forEach { segs.put(sealedJson(it)) }
        val streams = JSONObject()
        val expectedHz = mapOf("imu" to 100.0, "baro" to 10.0, "device" to 0.1, "fix" to 1.0)
        synchronized(counts) {
            for ((s, n) in counts) {
                val exp = expectedHz[s]?.let { Math.round(it * durationS) }
                streams.put(s, JSONObject().put("actual", n).put("expected", exp ?: JSONObject.NULL)
                    .put("longest_gap_ms", (maxGapNs[s] ?: 0L) / 1_000_000)
                    .put("median_hz", if (durationS > 0) Math.round(n / durationS * 10) / 10.0 else JSONObject.NULL))
            }
        }
        val quality = qualityScore(streams, expectedHz.keys)
        m.put("segments", segs).put("ended_ns", endNs).put("ended_utc_ms", System.currentTimeMillis()).put("streams", streams).put("quality", quality)
        File(d, "manifest.json").writeText(m.toString())
        File(d, "end.json").writeText(JSONObject().put("reason", endMsg.reason).put("duration_s", Math.round(durationS))
            .put("streams", streams).put("quality", quality).put("web_summary", endMsg.summary ?: JSONObject.NULL).toString())
        store.addFolder(d, m)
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
