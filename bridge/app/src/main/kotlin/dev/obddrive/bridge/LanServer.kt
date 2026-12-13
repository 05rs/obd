package dev.obddrive.bridge

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.net.URLDecoder
import java.util.concurrent.Semaphore
import javax.net.ssl.SSLServerSocket
import javax.net.ssl.SSLSocket
import kotlin.concurrent.thread

sealed interface LanEvent {
    data class Pulled(val name: String) : LanEvent
    data class Paired(val name: String) : LanEvent
    data object Lockout : LanEvent
    data class Error(val message: String) : LanEvent
}

/**
 * Tiny HTTPS/1.1 server for the paired computer, bound to the Wi-Fi address only and alive only during a sync window.
 * Read-only apart from `ack` (marks a trip as fetched) and `pair` (redeems a pairing code). Ten bad tokens close the window.
 */
class LanServer(
    private val store: TripStore,
    private val pairing: Pairing,
    private val bindAddr: InetAddress,
    private val onEvent: (LanEvent) -> Unit,
) {
    companion object {
        const val PORT = 8766
        const val MAX_FAILURES = 10
        private const val MAX_BODY = 64 * 1024
        private const val READ_TIMEOUT_MS = 15_000
        private const val MAX_CONNECTIONS = 8
        private const val REQUEST_DEADLINE_MS = 20_000L
    }

    private var server: SSLServerSocket? = null
    @Volatile private var running = false
    @Volatile private var failures = 0
    private val slots = Semaphore(MAX_CONNECTIONS)

    fun start() {
        val s = ServerCert.sslContext().serverSocketFactory.createServerSocket() as SSLServerSocket
        // TLS 1.2 signs with PKCS#1, which keystore-backed keys support; TLS 1.3 needs RSA-PSS through the same delegation.
        s.enabledProtocols = s.supportedProtocols.filter { it == "TLSv1.2" }.toTypedArray().ifEmpty { s.enabledProtocols }
        s.reuseAddress = true
        s.bind(InetSocketAddress(bindAddr, PORT), 8)
        server = s
        running = true
        thread(name = "obd-lan") { accept(s) }
    }

    fun stop() {
        running = false
        runCatching { server?.close() }
        server = null
    }

    private fun accept(s: SSLServerSocket) {
        while (running) {
            val c = try { s.accept() } catch (_: IOException) { break }
            if (!slots.tryAcquire()) { runCatching { c.close() }; continue }
            thread(name = "obd-lan-conn") {
                try { c.soTimeout = READ_TIMEOUT_MS; handle(c) } catch (_: Exception) { } finally { runCatching { c.close() }; slots.release() }
            }
        }
    }

    private fun handle(c: Socket) {
        // Handshake explicitly so a TLS failure is reported instead of looking like a silently closed connection.
        try { (c as? SSLSocket)?.startHandshake() }
        catch (e: Exception) { android.util.Log.w("obd-lan", "TLS handshake failed", e); onEvent(LanEvent.Error("TLS handshake failed: ${e.javaClass.simpleName}: ${e.message}")); return }
        val req = try { Http.read(c.getInputStream(), System.currentTimeMillis() + REQUEST_DEADLINE_MS) } catch (e: Exception) { onEvent(LanEvent.Error("request failed: ${e.message}")); null } ?: return
        route(req).write(c.getOutputStream())
    }

    private fun route(req: Http.Request): Http.Response {
        val path = req.path
        if (req.method == "POST" && path == "/v1/pair") return pair(req)
        val computer = pairing.verify(req.bearer)
        if (computer == null) {
            failures += 1
            if (failures >= MAX_FAILURES) onEvent(LanEvent.Lockout)
            return Http.json(401, JSONObject().put("error", "unauthorized"))
        }
        failures = 0
        val inFolder = Regex("^/v1/trips/([^/]+)/files/([^/]+)$").find(path)
        if (inFolder != null && req.method == "GET") return folderFile(inFolder.groupValues[1], inFolder.groupValues[2], req)
        val tripName = Regex("^/v1/trips/([^/]+)(/ack)?$").find(path)
        return when {
            req.method == "GET" && path == "/v1/health" -> Http.json(200, JSONObject().put("v", 1).put("tripsWaiting", store.waiting).put("fingerprint", ServerCert.fingerprintShort()))
            req.method == "GET" && path == "/v1/trips" -> {
                val since = req.query["since"]?.toLongOrNull() ?: 0L
                Http.json(200, JSONArray().also { arr -> store.list().filter { it.receivedAt > since }.forEach { arr.put(it.toJson()) } })
            }
            tripName != null && req.method == "GET" && tripName.groupValues[2].isEmpty() -> file(tripName.groupValues[1], req)
            tripName != null && req.method == "POST" && tripName.groupValues[2] == "/ack" -> {
                val sha = runCatching { JSONObject(req.body.toString(Charsets.UTF_8)).optString("sha256") }.getOrDefault("")
                if (store.markPulled(tripName.groupValues[1], sha)) { onEvent(LanEvent.Pulled(tripName.groupValues[1])); Http.json(200, JSONObject().put("ok", true)) }
                else Http.json(404, JSONObject().put("error", "no such trip or hash"))
            }
            else -> Http.json(404, JSONObject().put("error", "not found"))
        }
    }

    private fun folderFile(name: String, fileName: String, req: Http.Request): Http.Response {
        val meta = store.get(name) ?: return Http.json(404, JSONObject().put("error", "no such trip"))
        val entry = meta.files?.firstOrNull { it.name == fileName } ?: return Http.json(404, JSONObject().put("error", "no such file"))
        val f = store.fileIn(name, fileName) ?: return Http.json(404, JSONObject().put("error", "file missing"))
        return serve(f, entry.sha256, req)
    }

    private fun file(name: String, req: Http.Request): Http.Response {
        val meta = store.get(name) ?: return Http.json(404, JSONObject().put("error", "no such trip"))
        if (meta.isFolder) return Http.json(409, JSONObject().put("error", "folder trip: fetch /files/<name>").put("files", JSONArray().also { a -> meta.files?.forEach { a.put(it.name) } }))
        val f = store.file(name) ?: return Http.json(404, JSONObject().put("error", "file missing"))
        return serve(f, meta.sha256, req)
    }

    private fun serve(f: File, sha256: String, req: Http.Request): Http.Response {
        val range = Regex("^bytes=(\\d+)-(\\d*)$").find(req.headers["range"] ?: "")
        val start = range?.groupValues?.get(1)?.toLongOrNull() ?: 0L
        if (start >= f.length()) return Http.Response(416, mapOf("Content-Range" to "bytes */${f.length()}"), ByteArray(0))
        val headers = mutableMapOf("Content-Type" to (if (f.name.endsWith(".json")) "application/json" else "application/gzip"), "ETag" to "\"$sha256\"", "Accept-Ranges" to "bytes")
        if (range != null) headers["Content-Range"] = "bytes $start-${f.length() - 1}/${f.length()}"
        return Http.Response(if (range != null) 206 else 200, headers, null, f, start)
    }

    private fun pair(req: Http.Request): Http.Response {
        val body = runCatching { JSONObject(req.body.toString(Charsets.UTF_8)) }.getOrNull() ?: return Http.json(400, JSONObject().put("error", "bad json"))
        val token = pairing.redeem(body.optString("code"), body.optString("name"))
            ?: return Http.json(403, JSONObject().put("error", "wrong or expired code"))
        onEvent(LanEvent.Paired(body.optString("name")))
        return Http.json(200, JSONObject().put("token", token).put("fingerprint", ServerCert.fingerprint()))
    }
}

/** Just enough HTTP/1.1: one request per connection, Content-Length bodies, file responses with an optional start offset. */
object Http {
    class Request(val method: String, val path: String, val query: Map<String, String>, val headers: Map<String, String>, val body: ByteArray) {
        val bearer: String? get() = headers["authorization"]?.let { Regex("^Bearer\\s+(\\S+)$", RegexOption.IGNORE_CASE).find(it)?.groupValues?.get(1) }
    }

    class Response(val status: Int, val headers: Map<String, String>, val body: ByteArray?, val file: File? = null, val fileStart: Long = 0) {
        fun write(out: OutputStream) {
            val length = body?.size?.toLong() ?: ((file?.length() ?: 0L) - fileStart)
            val head = StringBuilder("HTTP/1.1 $status ${reason(status)}\r\n")
            (headers + mapOf("Content-Length" to length.toString(), "Connection" to "close", "Cache-Control" to "no-store")).forEach { (k, v) -> head.append("$k: $v\r\n") }
            head.append("\r\n")
            out.write(head.toString().toByteArray(Charsets.ISO_8859_1))
            if (body != null) out.write(body)
            else file?.inputStream()?.use { input -> input.skip(fileStart); input.copyTo(out) }
            out.flush()
        }
    }

    fun json(status: Int, value: Any): Response = Response(status, mapOf("Content-Type" to "application/json"), value.toString().toByteArray(Charsets.UTF_8))

    private const val MAX_HEADERS = 64

    fun read(raw: InputStream, deadlineMs: Long = Long.MAX_VALUE): Request? {
        val input = BufferedInputStream(raw)
        val requestLine = readLine(input, deadlineMs) ?: return null
        val parts = requestLine.split(" ")
        if (parts.size < 2) return null
        val headers = mutableMapOf<String, String>()
        while (true) {
            if (headers.size > MAX_HEADERS) return null
            val line = readLine(input, deadlineMs) ?: return null
            if (line.isEmpty()) break
            val i = line.indexOf(':')
            if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
        }
        val length = headers["content-length"]?.toIntOrNull() ?: 0
        if (length < 0 || length > 64 * 1024) return null
        val body = ByteArray(length)
        var got = 0
        while (got < length) { val n = input.read(body, got, length - got); if (n < 0) return null; got += n }
        val target = parts[1]
        val q = target.indexOf('?')
        val path = if (q >= 0) target.substring(0, q) else target
        val query = if (q >= 0) target.substring(q + 1).split("&").mapNotNull { kv -> kv.split("=", limit = 2).takeIf { it.size == 2 }?.let { URLDecoder.decode(it[0], "UTF-8") to URLDecoder.decode(it[1], "UTF-8") } }.toMap() else emptyMap()
        return Request(parts[0].uppercase(), path, query, headers, body)
    }

    private fun readLine(input: InputStream, deadlineMs: Long): String? {
        val buf = ByteArrayOutputStream()
        while (true) {
            if (System.currentTimeMillis() > deadlineMs) return null
            val b = input.read()
            if (b < 0) return if (buf.size() == 0) null else buf.toString("ISO-8859-1")
            if (b == '\n'.code) return buf.toString("ISO-8859-1").trimEnd('\r')
            buf.write(b)
            if (buf.size() > 8192) return null
        }
    }

    private fun reason(status: Int) = when (status) {
        200 -> "OK"; 206 -> "Partial Content"; 400 -> "Bad Request"; 401 -> "Unauthorized"; 403 -> "Forbidden"; 404 -> "Not Found"; 416 -> "Range Not Satisfiable"; else -> "Error"
    }
}
