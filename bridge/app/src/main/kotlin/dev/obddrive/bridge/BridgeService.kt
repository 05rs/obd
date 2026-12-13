package dev.obddrive.bridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.bluetooth.BluetoothAdapter
import android.bluetooth.BluetoothManager
import android.bluetooth.BluetoothSocket
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import java.io.IOException
import java.net.InetSocketAddress
import java.nio.ByteBuffer
import java.util.UUID
import kotlin.concurrent.thread
import org.java_websocket.WebSocket
import org.java_websocket.handshake.ClientHandshake
import org.java_websocket.server.WebSocketServer
import org.json.JSONObject

/**
 * Foreground service: opens the paired ELM327 over Bluetooth Classic (SPP record first, RFCOMM channel 1 as the
 * fallback that cheap clones need) and pipes the bytes to/from a WebSocket server on 127.0.0.1:PORT for the web app.
 */
class BridgeService : Service() {
    companion object {
        const val PORT = 8765
        const val EXTRA_MAC = "mac"
        const val ACTION_STOP = "dev.obddrive.bridge.STOP"
        private const val CHANNEL_ID = "bridge"
        private const val NOTIFICATION_ID = 1
        private const val RECONNECT_MS = 5000L
        private val SPP_UUID: UUID = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB")
        private val ALLOWED_ORIGINS = listOf("https://05rs.github.io", "http://127.0.0.1", "http://localhost", "https://127.0.0.1", "https://localhost")

        @Volatile var status: String = "Stopped"
        @Volatile var running: Boolean = false
        var onStatus: ((String) -> Unit)? = null
        private fun publish(s: String) { status = s; onStatus?.invoke(s) }
    }

    private var server: Server? = null
    private var socket: BluetoothSocket? = null
    private var worker: Thread? = null
    private var speaker: Speaker? = null
    private val tripStore by lazy { TripStore(this) }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val mac = intent?.getStringExtra(EXTRA_MAC) ?: getSharedPreferences("bridge", MODE_PRIVATE).getString("mac", null)
        if (mac == null) { publish("No adapter chosen"); stopSelf(); return START_NOT_STICKY }
        createChannel()
        startInForeground("Starting…")
        if (speaker == null) speaker = Speaker(this) { s -> publish(s) }
        if (!running) {
            running = true
            worker = thread(name = "obd-bridge") { loop(mac) }
        }
        return START_STICKY
    }

    private fun loop(mac: String) {
        try {
            server = Server(InetSocketAddress("127.0.0.1", PORT)).also { it.isReuseAddr = true; it.start() }
        } catch (e: Exception) {
            publish("Cannot listen on port $PORT: ${e.message}"); running = false; stopSelf(); return
        }
        while (running) {
            try {
                publish("Connecting to adapter…"); notify("Connecting to adapter…")
                socket = connectBluetooth(mac)
                publish("Adapter connected · web app: ws://127.0.0.1:$PORT"); notify("Connected · bridge on port $PORT")
                pump(socket!!)
            } catch (e: Exception) {
                closeBluetooth()
                server?.connections?.forEach { it.close(1011, "adapter disconnected") }
                if (!running) break
                publish("Bluetooth: ${e.message ?: "disconnected"} · retrying"); notify("Adapter disconnected · retrying")
                SystemClock.sleep(RECONNECT_MS)
            }
        }
    }

    @Suppress("MissingPermission")
    private fun connectBluetooth(mac: String): BluetoothSocket {
        val adapter: BluetoothAdapter = (getSystemService(BLUETOOTH_SERVICE) as BluetoothManager).adapter
            ?: throw IOException("Bluetooth not available")
        if (!adapter.isEnabled) throw IOException("Bluetooth is off")
        val device = adapter.getRemoteDevice(mac)
        // No cancelDiscovery(): it needs BLUETOOTH_SCAN on Android 12+, and we never start discovery.
        try {
            val s = device.createInsecureRfcommSocketToServiceRecord(SPP_UUID)
            s.connect()
            return s
        } catch (first: IOException) {
            // No SPP record (common on ELM327 clones): open RFCOMM channel 1 directly, like native OBD apps do.
            val method = device.javaClass.getMethod("createRfcommSocket", Int::class.javaPrimitiveType)
            val s = method.invoke(device, 1) as BluetoothSocket
            try { s.connect() } catch (second: IOException) { s.close(); throw IOException("channel 1 failed: ${second.message}") }
            return s
        }
    }

    private fun pump(s: BluetoothSocket) {
        val input = s.inputStream
        val buf = ByteArray(1024)
        while (running) {
            val n = input.read(buf)
            if (n < 0) throw IOException("adapter closed the link")
            val chunk = buf.copyOf(n)
            server?.broadcast(chunk)
        }
    }

    private fun writeToAdapter(bytes: ByteArray) {
        try { socket?.outputStream?.apply { write(bytes); flush() } } catch (e: IOException) { closeBluetooth() }
    }

    /** Accepts {"speak":"text"}; anything else is ignored. */
    private fun speakJson(message: String) {
        val m = Regex("\"speak\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\"").find(message) ?: return
        val text = m.groupValues[1].replace("\\\"", "\"").replace("\\n", " ")
        if (text.isNotBlank()) speaker?.speak(text)
    }

    /** After a drive, on a trusted Wi-Fi with trips waiting: a 15-minute window for the computer to pull. */
    private fun maybeOpenSync() {
        if (!SyncService.running && tripStore.waiting > 0 && Wifi.trusted(this)) SyncService.startOrNotify(this, SyncService.DEFAULT_MINUTES)
    }

    private fun closeBluetooth() { try { socket?.close() } catch (_: IOException) {}; socket = null }

    override fun onDestroy() {
        running = false
        speaker?.shutdown(); speaker = null
        closeBluetooth()
        try { server?.stop(500) } catch (_: Exception) {}
        server = null
        publish("Stopped")
        super.onDestroy()
    }

    /**
     * Three endpoints on the same port: "/" pipes bytes to the adapter, "/tts" takes {"speak":"..."} and ducks music while
     * speaking, "/trips" receives finished trip files (trip.put JSON, binary chunks, trip.ack reply). Only "/" ever
     * reaches the adapter.
     */
    inner class Server(addr: InetSocketAddress) : WebSocketServer(addr) {
        private val ttsClients = java.util.Collections.synchronizedSet(mutableSetOf<WebSocket>())
        private val tripClients = java.util.Collections.synchronizedMap(mutableMapOf<WebSocket, TripStore.Upload?>())
        private fun isTts(conn: WebSocket) = ttsClients.contains(conn)
        private fun isTrips(conn: WebSocket) = tripClients.containsKey(conn)
        /** Browsers always send Origin: only the OBD Drive site and local development pages may use the bridge. */
        private fun originAllowed(handshake: ClientHandshake): Boolean {
            val origin = handshake.getFieldValue("Origin")
            return origin.isNullOrEmpty() || ALLOWED_ORIGINS.any { origin.startsWith(it) }
        }
        override fun onOpen(conn: WebSocket, handshake: ClientHandshake) {
            if (!originAllowed(handshake)) { conn.close(1008, "origin not allowed"); return }
            val path = handshake.resourceDescriptor
            if (path.startsWith("/tts")) { ttsClients.add(conn); return }
            if (path.startsWith("/trips")) { tripClients[conn] = null; return }
            publish("Web app connected · adapter ${if (socket != null) "up" else "down"}")
        }
        override fun onClose(conn: WebSocket, code: Int, reason: String, remote: Boolean) {
            if (ttsClients.remove(conn)) return
            if (isTrips(conn)) { tripClients.remove(conn)?.abort(); return }
            publish("Web app disconnected · bridge on port $PORT")
            maybeOpenSync()
        }
        override fun onMessage(conn: WebSocket, message: String) {
            if (isTts(conn)) { speakJson(message); conn.send("{\"ok\":true}"); return }
            if (isTrips(conn)) { tripText(conn, message); return }
            writeToAdapter(message.toByteArray(Charsets.ISO_8859_1))
        }
        override fun broadcast(data: ByteArray) { synchronized(connections) { connections.filter { !isTts(it) && !isTrips(it) && it.isOpen }.forEach { it.send(data) } } }
        override fun onMessage(conn: WebSocket, message: ByteBuffer) {
            val b = ByteArray(message.remaining()); message.get(b)
            if (isTrips(conn)) { tripBytes(conn, b); return }
            writeToAdapter(b)
        }

        /** {"type":"trip.put","name":…,"bytes":…,"sha256":…} opens an upload; anything else on /trips is ignored. */
        private fun tripText(conn: WebSocket, message: String) {
            val put = runCatching { JSONObject(message) }.getOrNull() ?: return
            if (put.optString("type") != "trip.put") return
            tripClients[conn]?.abort()
            tripStore.begin(put).fold(
                onSuccess = { up -> tripClients[conn] = up; if (up.expectedBytes == 0L) tripComplete(conn, up) },
                onFailure = { e -> conn.send(ack(put.optString("name"), null, false, e.message)) },
            )
        }
        private fun tripBytes(conn: WebSocket, b: ByteArray) {
            val up = tripClients[conn] ?: return
            runCatching { up.append(b) }.onFailure { e -> up.abort(); tripClients[conn] = null; conn.send(ack(up.name, null, false, e.message)); return }
            if (up.received >= up.expectedBytes) tripComplete(conn, up)
        }
        private fun tripComplete(conn: WebSocket, up: TripStore.Upload) {
            tripClients[conn] = null
            up.finish().fold(
                onSuccess = { meta ->
                    conn.send(ack(meta.name, meta.sha256, true, null))
                    publish("Trip saved · ${meta.name} · ${meta.bytes / 1024} KB · ${tripStore.summary()}")
                    maybeOpenSync()
                },
                onFailure = { e -> conn.send(ack(up.name, null, false, e.message)) },
            )
        }
        private fun ack(name: String, sha: String?, ok: Boolean, error: String?): String = JSONObject()
            .put("type", "trip.ack").put("name", name).put("sha256", sha ?: JSONObject.NULL).put("ok", ok)
            .put("pulled", false).put("error", error ?: JSONObject.NULL).toString()
        override fun onError(conn: WebSocket?, ex: Exception) { publish("WebSocket: ${ex.message}") }
        override fun onStart() { connectionLostTimeout = 0 }
    }

    private fun createChannel() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "OBD Bridge", NotificationManager.IMPORTANCE_LOW))
    }

    private fun build(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 1, Intent(this, BridgeService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_data_bluetooth)
            .setContentTitle("OBD Bridge").setContentText(text).setContentIntent(open).setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Stop", stop).build())
            .build()
    }

    private fun startInForeground(text: String) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, build(text), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
        else startForeground(NOTIFICATION_ID, build(text))
    }

    private fun notify(text: String) { getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, build(text)) }
}
