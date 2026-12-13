package dev.obddrive.bridge.rec

import org.json.JSONObject

/**
 * Watches the bytes between the web app and the adapter and writes one `elm` row per command: send time, reply time,
 * command, raw reply (prompt stripped) and the ELM error token if any. Replies are framed on the '>' prompt.
 */
class ElmTap(private val rec: TripRecorder) {
    companion object {
        val ERROR_TOKENS = listOf("NO DATA", "CAN ERROR", "BUFFER FULL", "BUS INIT", "BUS BUSY", "BUS ERROR", "DATA ERROR", "FB ERROR", "LV RESET", "STOPPED", "UNABLE TO CONNECT", "ERR", "?")
        const val MAX_REPLY = 4096
    }

    private var cmd: String? = null
    private var txNs = 0L
    private val buf = StringBuilder()

    /** Forget a half-finished command so it cannot leak into the next trip as a bogus timeout row. */
    @Synchronized
    fun reset() { cmd = null; buf.setLength(0) }

    @Synchronized
    fun tx(bytes: ByteArray) {
        val text = String(bytes, Charsets.ISO_8859_1).trim()
        if (text.isEmpty()) return
        if (cmd != null) emit(null)                 // previous command got no prompt: log it as a timeout
        cmd = text; txNs = TripRecorder.ns(); buf.setLength(0)
    }

    @Synchronized
    fun rx(bytes: ByteArray) {
        if (cmd == null) return
        buf.append(String(bytes, Charsets.ISO_8859_1))
        if (buf.length > MAX_REPLY) buf.delete(0, buf.length - MAX_REPLY)   // keep the tail: that is where the prompt arrives
        val idx = buf.indexOf(">")
        if (idx >= 0) emit(buf.substring(0, idx))
    }

    private fun emit(reply: String?) {
        val c = cmd ?: return
        cmd = null
        if (!rec.active) return
        val clean = reply?.replace("\u0000", "")?.replace(Regex("[\\r\\n]+"), " ")?.trim()
        val err = clean?.let { r -> ERROR_TOKENS.firstOrNull { r.contains(it) } }
        rec.row("elm", JSONObject().put("ns", txNs).put("rx_ns", if (reply == null) JSONObject.NULL else TripRecorder.ns())
            .put("cmd", c).put("resp", clean ?: JSONObject.NULL).put("err", err ?: if (reply == null) "timeout" else JSONObject.NULL))
    }
}
