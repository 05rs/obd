package dev.obddrive.bridge

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import kotlin.concurrent.thread

/**
 * A sync window: for a few minutes the TLS server listens on the Wi-Fi address and the service is advertised over
 * mDNS so `tools/pull_trips.py` on a paired computer can fetch new trips. Opens after a drive on a trusted network,
 * while charging on a trusted network (SyncWorker), from the Sync now button, from the Quick Settings tile, or for pairing.
 */
class SyncService : Service() {
    companion object {
        const val ACTION_STOP = "dev.obddrive.bridge.SYNC_STOP"
        const val EXTRA_MINUTES = "minutes"
        const val EXTRA_PAIR = "pair"
        const val DEFAULT_MINUTES = 15
        private const val CHANNEL_ID = "sync"
        private const val NOTIFICATION_ID = 2
        private const val TICK_MS = 30_000L

        @Volatile var running = false
        @Volatile var status: String = "Sync closed"
        @Volatile var pairingText: String? = null
        var onStatus: ((String) -> Unit)? = null
        private fun publish(s: String) { status = s; onStatus?.invoke(s) }

        /** True when the service could be started. Android 12+ refuses foreground starts from the background. */
        fun start(ctx: Context, minutes: Int = DEFAULT_MINUTES, pair: Boolean = false): Boolean {
            val i = Intent(ctx, SyncService::class.java).putExtra(EXTRA_MINUTES, minutes).putExtra(EXTRA_PAIR, pair)
            return runCatching { if (Build.VERSION.SDK_INT >= 26) ctx.startForegroundService(i) else ctx.startService(i) }
                .onFailure { publish("Sync could not start from the background: ${it.message}") }.isSuccess
        }

        /** Background callers (worker, bridge after a drive): start, or leave a notification the user can tap. */
        fun startOrNotify(ctx: Context, minutes: Int = DEFAULT_MINUTES) {
            if (start(ctx, minutes)) return
            val nm = ctx.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL_ID, "Trip sync", NotificationManager.IMPORTANCE_LOW))
            val open = PendingIntent.getActivity(ctx, 3, Intent(ctx, MainActivity::class.java).putExtra(MainActivity.EXTRA_START_SYNC, true), PendingIntent.FLAG_IMMUTABLE)
            nm.notify(NOTIFICATION_ID + 1, Notification.Builder(ctx, CHANNEL_ID).setSmallIcon(android.R.drawable.stat_sys_upload)
                .setContentTitle("OBD Drive trips waiting").setContentText("Tap to open a sync window for the computer").setContentIntent(open).setAutoCancel(true).build())
        }
        fun stop(ctx: Context) { ctx.startService(Intent(ctx, SyncService::class.java).setAction(ACTION_STOP)) }
    }

    private val handler = Handler(Looper.getMainLooper())
    private val store by lazy { TripStore(this) }
    private val pairing by lazy { Pairing(this) }
    private var server: LanServer? = null
    private var nsd: NsdManager? = null
    private var nsdListener: NsdManager.RegistrationListener? = null
    private var endsAt = 0L
    private var pulled = 0
    @Volatile private var failed = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) { stopSelf(); return START_NOT_STICKY }
        val minutes = intent?.getIntExtra(EXTRA_MINUTES, DEFAULT_MINUTES) ?: DEFAULT_MINUTES
        createChannel()
        startInForeground("Opening sync…")
        endsAt = maxOf(endsAt, System.currentTimeMillis() + minutes * 60_000L)
        val wantPair = intent?.getBooleanExtra(EXTRA_PAIR, false) == true
        // Key generation (first use) and the TLS setup can take seconds: never on the main thread.
        thread(name = "obd-sync-open") {
            val pairText = if (wantPair) runCatching { pairing.open().let { "Pairing code ${it.code} (2 min)\nCertificate ${ServerCert.fingerprint(this)}" } }
                .getOrElse { "Pairing unavailable: ${it.message}" } else null
            val ok = running || open()
            handler.post {
                if (pairText != null) pairingText = pairText
                if (ok) tick() else stopSelf()
            }
        }
        return START_NOT_STICKY
    }

    /** Bind the TLS server to the Wi-Fi address and advertise it. False (with the reason published) when that is impossible. */
    private fun open(): Boolean {
        val addr = Wifi.address(this)
        if (addr == null) { failed = true; publish("Sync needs Wi-Fi: not listening"); return false }
        return try {
            val s = LanServer(this, store, pairing, addr) { e -> handler.post { onEvent(e) } }
            s.start()
            server = s
            running = true
            registerNsd()
            publish("Sync open on ${addr.hostAddress}:${LanServer.PORT}")
            true
        } catch (e: Exception) {
            failed = true
            publish("Sync could not start: ${e.message}")
            false
        }
    }

    private fun onEvent(e: LanEvent) {
        when (e) {
            is LanEvent.Pulled -> { pulled += 1; publish("Computer fetched ${e.name}") }
            is LanEvent.Paired -> { pairingText = null; publish("Paired with ${e.name}") }
            LanEvent.Lockout -> { failed = true; publish("Too many bad tokens: sync closed"); stopSelf() }
            is LanEvent.Error -> publish(e.message)
        }
    }

    private fun tick() {
        handler.removeCallbacksAndMessages(null)
        val left = endsAt - System.currentTimeMillis()
        val waiting = store.waiting
        val pairingOpen = pairing.active?.let { it.expiresAt > System.currentTimeMillis() } == true
        if (!pairingOpen) pairingText = null
        if (left <= 0 || (pulled > 0 && waiting == 0 && !pairingOpen)) { stopSelf(); return }
        notify("Sync open, ${(left + 59_999) / 60_000} min left, $waiting trip${if (waiting == 1) "" else "s"} waiting")
        handler.postDelayed({ tick() }, TICK_MS)
    }

    private fun registerNsd() {
        val info = NsdServiceInfo().apply {
            serviceName = "OBD Bridge"
            serviceType = "_obddrive._tcp."
            port = LanServer.PORT
            setAttribute("id", ServerCert.fingerprintShort(this@SyncService))
            setAttribute("v", "1")
            setAttribute("fp", ServerCert.fingerprintShort(this@SyncService))
        }
        val listener = object : NsdManager.RegistrationListener {
            override fun onServiceRegistered(i: NsdServiceInfo) {}
            override fun onRegistrationFailed(i: NsdServiceInfo, code: Int) { publish("mDNS registration failed ($code); use --host") }
            override fun onServiceUnregistered(i: NsdServiceInfo) {}
            override fun onUnregistrationFailed(i: NsdServiceInfo, code: Int) {}
        }
        nsd = (getSystemService(Context.NSD_SERVICE) as? NsdManager)?.also { it.registerService(info, NsdManager.PROTOCOL_DNS_SD, listener) }
        nsdListener = listener
    }

    override fun onDestroy() {
        handler.removeCallbacksAndMessages(null)
        running = false
        nsdListener?.let { l -> runCatching { nsd?.unregisterService(l) } }
        nsdListener = null
        server?.stop(); server = null
        pairing.close(); pairingText = null
        if (!failed) publish("Sync closed")
        super.onDestroy()
    }

    private fun createChannel() {
        getSystemService(NotificationManager::class.java).createNotificationChannel(NotificationChannel(CHANNEL_ID, "Trip sync", NotificationManager.IMPORTANCE_LOW))
    }

    private fun build(text: String): Notification {
        val open = PendingIntent.getActivity(this, 0, Intent(this, MainActivity::class.java), PendingIntent.FLAG_IMMUTABLE)
        val stop = PendingIntent.getService(this, 2, Intent(this, SyncService::class.java).setAction(ACTION_STOP), PendingIntent.FLAG_IMMUTABLE)
        return Notification.Builder(this, CHANNEL_ID)
            .setSmallIcon(android.R.drawable.stat_sys_upload)
            .setContentTitle("OBD Drive trips").setContentText(text).setContentIntent(open).setOngoing(true)
            .addAction(Notification.Action.Builder(null, "Close", stop).build())
            .build()
    }

    private fun startInForeground(text: String) {
        if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, build(text), ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC)
        else startForeground(NOTIFICATION_ID, build(text))
    }

    private fun notify(text: String) { getSystemService(NotificationManager::class.java).notify(NOTIFICATION_ID, build(text)) }
}
