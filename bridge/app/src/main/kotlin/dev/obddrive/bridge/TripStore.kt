package dev.obddrive.bridge

import android.content.ContentValues
import android.content.Context
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** One stored trip file and what we know about it. `pulledAt` is set once a paired computer has fetched and acknowledged it. */
data class TripFile(val name: String, val bytes: Long, val sha256: String)

/** A stored trip: a single `.jsonl.gz` from the web app, or (files != null) a folder recorded by the bridge. */
data class TripMeta(
    val name: String, val bytes: Long, val sha256: String, val start: Long?, val end: Long?, val km: Double?,
    val receivedAt: Long, val pulledAt: Long?, val files: List<TripFile>? = null,
) {
    val isFolder: Boolean get() = files != null
    fun toJson(): JSONObject = JSONObject()
        .put("name", name).put("bytes", bytes).put("sha256", sha256)
        .put("start", start ?: JSONObject.NULL).put("end", end ?: JSONObject.NULL).put("km", km ?: JSONObject.NULL)
        .put("receivedAt", receivedAt).put("pulledAt", pulledAt ?: JSONObject.NULL)
        .put("files", files?.let { fs -> JSONArray().also { a -> fs.forEach { f -> a.put(JSONObject().put("name", f.name).put("bytes", f.bytes).put("sha256", f.sha256)) } } } ?: JSONObject.NULL)

    companion object {
        fun from(o: JSONObject): TripMeta = TripMeta(
            name = o.getString("name"), bytes = o.getLong("bytes"), sha256 = o.getString("sha256"),
            start = if (o.isNull("start")) null else o.getLong("start"), end = if (o.isNull("end")) null else o.getLong("end"),
            km = if (o.isNull("km")) null else o.getDouble("km"), receivedAt = o.getLong("receivedAt"),
            pulledAt = if (o.isNull("pulledAt")) null else o.getLong("pulledAt"),
            files = o.optJSONArray("files")?.let { a -> List(a.length()) { i -> a.getJSONObject(i).let { TripFile(it.getString("name"), it.getLong("bytes"), it.getString("sha256")) } } },
        )
    }
}

/**
 * App-private trip storage: filesDir/trips/<name>.jsonl.gz plus index.json. Uploads land in a .partial file, are
 * hash-checked, then renamed. Retention: pulled trips are kept 30 days; unpulled ones until pulled or the 500 MB cap.
 */
class TripStore(private val context: Context) {
    companion object {
        val NAME_RE = Regex("^trip-\\d{8}-\\d{4}(-\\d+)?\\.jsonl\\.gz$")
        val FOLDER_RE = Regex("^trip-\\d{8}-\\d{4}(-\\d+)?$")
        val FILE_RE = Regex("^(manifest\\.json|end\\.json|seg-\\d{4}\\.(jsonl|imu\\.bin)\\.gz)$")
        /** Same rule as the web app: trip-YYYYMMDD-HHMM in local time. */
        fun tripName(wallMs: Long): String = "trip-" + SimpleDateFormat("yyyyMMdd-HHmm", Locale.US).format(Date(wallMs))
        fun sha256(f: File): String {
            val d = MessageDigest.getInstance("SHA-256")
            f.inputStream().use { input -> val b = ByteArray(1 shl 16); while (true) { val n = input.read(b); if (n < 0) break; d.update(b, 0, n) } }
            return d.digest().joinToString("") { "%02x".format(it) }
        }
        const val MAX_TOTAL_BYTES = 500L * 1024 * 1024
        const val MAX_TRIP_BYTES = 64L * 1024 * 1024
        const val PULLED_KEEP_MS = 30L * 24 * 3600 * 1000
        const val PREF_COPY_DOWNLOADS = "copyDownloads"
        private const val DOWNLOADS_SUBDIR = "OBD Drive"
    }

    private val dir = File(context.filesDir, "trips").apply { mkdirs() }
    private val indexFile = File(dir, "index.json")
    private val prefs = context.getSharedPreferences("bridge", Context.MODE_PRIVATE)

    @Synchronized
    fun list(): List<TripMeta> = runCatching {
        if (!indexFile.exists()) return emptyList()
        val arr = JSONArray(indexFile.readText())
        List(arr.length()) { TripMeta.from(arr.getJSONObject(it)) }.filter { File(dir, it.name).exists() }   // folders and files alike
    }.getOrDefault(emptyList())

    @Synchronized
    private fun save(list: List<TripMeta>) {
        val tmp = File(dir, "index.json.tmp")
        tmp.writeText(JSONArray().also { arr -> list.forEach { arr.put(it.toJson()) } }.toString())
        tmp.renameTo(indexFile)
    }

    fun file(name: String): File? = if (NAME_RE.matches(name)) File(dir, name).takeIf { it.isFile } else null
    /** A file inside a bridge-recorded trip folder. */
    fun fileIn(name: String, fileName: String): File? =
        if (FOLDER_RE.matches(name) && FILE_RE.matches(fileName)) File(File(dir, name), fileName).takeIf { it.isFile } else null

    /** Register (or refresh) a trip folder written by TripRecorder; the manifest's hash is the trip's identity. */
    @Synchronized
    fun addFolder(folder: File, manifest: JSONObject) {
        if (!FOLDER_RE.matches(folder.name)) return
        val files = (folder.listFiles { f -> f.isFile && FILE_RE.matches(f.name) } ?: emptyArray()).sortedBy { it.name }.map { TripFile(it.name, it.length(), sha256(it)) }
        val manifestSha = files.firstOrNull { it.name == "manifest.json" }?.sha256 ?: return
        val hdr = manifest.optJSONObject("web_hdr")
        val meta = TripMeta(
            name = folder.name, bytes = files.sumOf { it.bytes }, sha256 = manifestSha,
            start = manifest.optLong("started_utc_ms").takeIf { it > 0 }, end = manifest.optLong("ended_utc_ms").takeIf { it > 0 },
            km = null, receivedAt = System.currentTimeMillis(), pulledAt = null, files = files,
        )
        save(list().filter { it.name != folder.name } + meta)
        if (hdr != null) retention()
    }
    fun get(name: String): TripMeta? = list().firstOrNull { it.name == name }
    val waiting: Int get() = list().count { it.pulledAt == null }
    val totalBytes: Long get() = list().sumOf { it.bytes }
    fun summary(): String {
        val l = list()
        return "${l.size} trip${if (l.size == 1) "" else "s"} stored · ${l.count { it.pulledAt == null }} waiting for the computer · ${l.sumOf { it.bytes } / 1024 / 1024} MB"
    }

    /** Start receiving a trip announced by a `trip.put` message. Validates the name, size and hash format. */
    fun begin(put: JSONObject): Result<Upload> {
        val name = put.optString("name")
        if (!NAME_RE.matches(name)) return Result.failure(IllegalArgumentException("bad trip name"))
        val bytes = put.optLong("bytes", -1)
        if (bytes < 0 || bytes > MAX_TRIP_BYTES) return Result.failure(IllegalArgumentException("bad size"))
        val sha = put.optString("sha256").lowercase()
        if (!Regex("^[0-9a-f]{64}$").matches(sha)) return Result.failure(IllegalArgumentException("bad sha256"))
        if (dir.usableSpace < bytes + 16L * 1024 * 1024) return Result.failure(IllegalStateException("not enough space on the phone"))
        return runCatching { Upload(name, bytes, sha, put) }
    }

    inner class Upload(val name: String, val expectedBytes: Long, private val expectedSha: String, private val put: JSONObject) {
        private val partial = File(dir, "$name.partial")
        private val out = FileOutputStream(partial)
        private val digest = MessageDigest.getInstance("SHA-256")
        var received = 0L
            private set

        fun append(b: ByteArray) { out.write(b); digest.update(b); received += b.size }

        /** Verify, rename into place (replacing an older copy of the same name), index, optional Downloads copy, retention. */
        fun finish(): Result<TripMeta> {
            out.close()
            val sha = digest.digest().joinToString("") { "%02x".format(it) }
            if (received != expectedBytes) { partial.delete(); return Result.failure(IllegalStateException("size mismatch: got $received of $expectedBytes")) }
            if (sha != expectedSha) { partial.delete(); return Result.failure(IllegalStateException("hash mismatch")) }
            val target = File(dir, name)
            target.delete()
            if (!partial.renameTo(target)) { partial.delete(); return Result.failure(IllegalStateException("could not store the file")) }
            val meta = TripMeta(
                name = name, bytes = received, sha256 = sha,
                start = put.optLong("start").takeIf { put.has("start") && !put.isNull("start") },
                end = put.optLong("end").takeIf { put.has("end") && !put.isNull("end") },
                km = put.optDouble("km").takeIf { put.has("km") && !put.isNull("km") && !it.isNaN() },
                receivedAt = System.currentTimeMillis(), pulledAt = null,
            )
            synchronized(this@TripStore) { save(list().filter { it.name != name } + meta) }
            if (prefs.getBoolean(PREF_COPY_DOWNLOADS, false)) runCatching { copyToDownloads(target) }
            retention()
            return Result.success(meta)
        }

        fun abort() { runCatching { out.close() }; partial.delete() }
    }

    @Synchronized
    fun markPulled(name: String, sha256: String): Boolean {
        val l = list()
        val hit = l.firstOrNull { it.name == name && it.sha256.equals(sha256, ignoreCase = true) } ?: return false
        save(l.map { if (it.name == name) hit.copy(pulledAt = System.currentTimeMillis()) else it })
        return true
    }

    /** Returns a note when unpulled trips had to go, else null. */
    @Synchronized
    fun retention(): String? {
        val now = System.currentTimeMillis()
        var l = list()
        val expired = l.filter { it.pulledAt != null && now - (it.pulledAt ?: now) > PULLED_KEEP_MS }
        expired.forEach { File(dir, it.name).deleteRecursively() }
        l = l - expired.toSet()
        var total = l.sumOf { it.bytes }
        var droppedUnpulled = 0
        for (t in l.sortedWith(compareBy<TripMeta> { it.pulledAt == null }.thenBy { it.receivedAt })) {
            if (total <= MAX_TOTAL_BYTES) break
            File(dir, t.name).deleteRecursively(); total -= t.bytes; l = l - t
            if (t.pulledAt == null) droppedUnpulled++
        }
        save(l)
        return if (droppedUnpulled > 0) "Storage full: $droppedUnpulled trip(s) deleted before the computer fetched them" else null
    }

    /** Public copy in Downloads/OBD Drive for `adb pull` or a file manager (Android 10+). */
    private fun copyToDownloads(f: File) {
        if (Build.VERSION.SDK_INT < 29) return
        val resolver = context.contentResolver
        val values = ContentValues().apply {
            put(MediaStore.Downloads.DISPLAY_NAME, f.name)
            put(MediaStore.Downloads.MIME_TYPE, "application/gzip")
            put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + DOWNLOADS_SUBDIR)
            put(MediaStore.Downloads.IS_PENDING, 1)
        }
        val uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values) ?: return
        resolver.openOutputStream(uri)?.use { out -> f.inputStream().use { it.copyTo(out) } }
        values.clear(); values.put(MediaStore.Downloads.IS_PENDING, 0)
        resolver.update(uri, values, null, null)
    }
}
