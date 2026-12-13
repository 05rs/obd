package dev.obddrive.bridge.rec

import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.util.zip.GZIPOutputStream

/**
 * One trip folder's append-only segments. Rows go to `seg-NNNN.jsonl.part`, motion blocks to `seg-NNNN.imu.bin.part`;
 * both are fsynced every few seconds and sealed (gzipped, hashed, renamed) when the segment closes. A `.part` left by
 * a crash is sealed on the next start with `recovered = true`. Single-threaded: owned by TripRecorder's writer thread.
 */
class SegmentWriter(private val dir: File) {
    companion object {
        const val SEGMENT_MS = 5 * 60_000L
        const val FSYNC_MS = 5_000L

        data class Sealed(val name: String, val bytes: Long, val sha256: String, val rows: Long, val recovered: Boolean)

        /** Gzip `part` to its final name, delete the part, return what the manifest needs. */
        fun seal(part: File, recovered: Boolean, rows: Long = -1): Sealed? {
            if (!part.exists()) return null
            val finalName = part.name.removeSuffix(".part") + ".gz"
            val target = File(part.parentFile, finalName)
            val digest = MessageDigest.getInstance("SHA-256")
            FileOutputStream(target).use { fos ->
                // sync while the descriptor is still open: GZIPOutputStream.close() closes fos too
                GZIPOutputStream(fos, 64 * 1024).use { gz -> part.inputStream().use { it.copyTo(gz) }; gz.finish(); gz.flush(); fos.fd.sync() }
            }
            target.inputStream().use { input -> val b = ByteArray(1 shl 16); while (true) { val n = input.read(b); if (n < 0) break; digest.update(b, 0, n) } }
            val lines = if (rows >= 0) rows else if (part.name.endsWith(".jsonl.part")) part.useLines { it.count().toLong() } else -1L
            part.delete()
            return Sealed(finalName, target.length(), digest.digest().joinToString("") { "%02x".format(it) }, lines, recovered)
        }

        /** Every `.part` in a trip folder, sealed as recovered. */
        fun recover(dir: File): List<Sealed> =
            (dir.listFiles { f -> f.name.endsWith(".part") } ?: emptyArray()).sortedBy { it.name }.mapNotNull { seal(it, recovered = true) }
    }

    private var index = 0
    private var rows: RandomAccessFile? = null
    private var imu: RandomAccessFile? = null
    private var rowCount = 0L
    private var openedAt = 0L
    private var lastSync = 0L
    val sealed = mutableListOf<Sealed>()

    private fun name(ext: String) = "seg-%04d.%s.part".format(index, ext)

    fun open(nowMs: Long) {
        index += 1
        rows = RandomAccessFile(File(dir, name("jsonl")), "rw").also { it.seek(it.length()) }
        imu = null
        rowCount = 0; openedAt = nowMs; lastSync = nowMs
    }

    fun writeRow(line: String, nowMs: Long) {
        rotateIfDue(nowMs)
        rows?.write(line.toByteArray(Charsets.UTF_8)); rowCount += 1
        syncIfDue(nowMs)
    }

    fun writeImu(block: ByteArray, nowMs: Long) {
        rotateIfDue(nowMs)
        val f = imu ?: RandomAccessFile(File(dir, name("imu.bin")), "rw").also { it.seek(it.length()); imu = it }
        f.write(block)
        syncIfDue(nowMs)
    }

    private fun rotateIfDue(nowMs: Long) { if (rows != null && nowMs - openedAt >= SEGMENT_MS) { runCatching { close() }; open(nowMs) } }

    private fun syncIfDue(nowMs: Long) {
        if (nowMs - lastSync < FSYNC_MS) return
        lastSync = nowMs
        runCatching { rows?.fd?.sync() }; runCatching { imu?.fd?.sync() }
    }

    /** Seal the open segment(s); each file independently, so one failure cannot skip the other. */
    fun close() {
        val r = rows; val i = imu
        rows = null; imu = null
        r?.let { f -> runCatching { runCatching { f.fd.sync() }; f.close(); seal(File(dir, name("jsonl")), recovered = false, rows = rowCount)?.let(sealed::add) } }
        i?.let { f -> runCatching { runCatching { f.fd.sync() }; f.close(); seal(File(dir, name("imu.bin")), recovered = false)?.let(sealed::add) } }
    }
}
