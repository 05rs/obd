package dev.obddrive.bridge

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.text.InputType
import android.view.View
import android.widget.EditText
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView

/** One screen: pick the paired adapter, start/stop the bridge, read its status. */
class MainActivity : Activity() {
    companion object { const val EXTRA_START_SYNC = "startSync" }
    private lateinit var status: TextView
    private lateinit var tripsInfo: TextView
    private lateinit var syncStatus: TextView
    private lateinit var pairInfo: TextView
    private lateinit var ssidInfo: TextView
    private lateinit var trustedInput: EditText
    private lateinit var computers: LinearLayout
    private lateinit var spinner: Spinner
    private val tripStore by lazy { TripStore(this) }
    private val pairing by lazy { Pairing(this) }
    private val handler = Handler(Looper.getMainLooper())
    private var devices: List<Pair<String, String>> = emptyList()   // name to MAC

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val pad = (16 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL; setPadding(pad, pad, pad, pad) }
        root.addView(TextView(this).apply { text = "OBD Bridge"; textSize = 22f })
        root.addView(TextView(this).apply {
            text = "Connects your paired ELM327 over Bluetooth Classic and serves it to OBD Drive at ws://127.0.0.1:${BridgeService.PORT}. " +
                "Keep this running while you drive; the web app's Connect button does the rest."
            setPadding(0, pad / 2, 0, pad)
        })
        root.addView(TextView(this).apply { text = "Paired adapter" })
        spinner = Spinner(this)
        root.addView(spinner)
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, pad, 0, pad) }
        row.addView(Button(this).apply { text = "Start bridge"; setOnClickListener { start() } })
        row.addView(Button(this).apply { text = "Stop"; setOnClickListener { stopService(Intent(this@MainActivity, BridgeService::class.java)) } })
        root.addView(row)
        status = TextView(this).apply { textSize = 16f }
        root.addView(status)
        root.addView(TextView(this).apply { text = "Trips"; textSize = 18f; setPadding(0, pad, 0, pad / 4) })
        tripsInfo = TextView(this)
        root.addView(tripsInfo)
        root.addView(CheckBox(this).apply {
            text = "Also copy new trips to Downloads/OBD Drive (for a USB cable or a file manager)"
            isChecked = getSharedPreferences("bridge", MODE_PRIVATE).getBoolean(TripStore.PREF_COPY_DOWNLOADS, false)
            setOnCheckedChangeListener { _, on -> getSharedPreferences("bridge", MODE_PRIVATE).edit().putBoolean(TripStore.PREF_COPY_DOWNLOADS, on).apply() }
        })
        root.addView(TextView(this).apply {
            text = "OBD Drive hands each finished trip to this app over the local socket. Files stay private to this app until a paired computer fetches them."
            alpha = 0.7f
        })
        root.addView(TextView(this).apply {
            text = "If the adapter is missing above, pair it first in Android Bluetooth settings (PIN 1234 or 0000). " +
                "Close Car Scanner and other OBD apps: the adapter serves one app at a time."
            setPadding(0, pad, 0, 0); alpha = 0.7f
        })
        buildSyncSection(root, pad)
        setContentView(ScrollView(this).apply { addView(root) })
        requestPermissions()
        SyncWorker.schedule(this)
        if (intent?.getBooleanExtra(EXTRA_START_SYNC, false) == true) SyncService.start(this)
    }

    override fun onNewIntent(intent: Intent?) {
        super.onNewIntent(intent)
        if (intent?.getBooleanExtra(EXTRA_START_SYNC, false) == true) SyncService.start(this)
    }

    /** Sync to computer: window controls, pairing, trusted Wi-Fi list, paired computers. */
    private fun buildSyncSection(root: LinearLayout, pad: Int) {
        root.addView(TextView(this).apply { text = "Sync to computer"; textSize = 18f; setPadding(0, pad, 0, pad / 4) })
        root.addView(TextView(this).apply {
            text = "During a sync window a paired computer on the same Wi-Fi can fetch new trips (python3 tools/pull_trips.py). " +
                "Windows open for 15 min after a drive and while charging, on trusted Wi-Fi only, or when you tap Sync now."
            alpha = 0.7f
        })
        syncStatus = TextView(this).apply { textSize = 16f; setPadding(0, pad / 2, 0, 0) }
        root.addView(syncStatus)
        val row = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL; setPadding(0, pad / 2, 0, 0) }
        row.addView(Button(this).apply { text = "Sync now"; setOnClickListener { SyncService.start(this@MainActivity) } })
        row.addView(Button(this).apply { text = "Pair a computer"; setOnClickListener { SyncService.start(this@MainActivity, 5, pair = true) } })
        row.addView(Button(this).apply { text = "Close"; setOnClickListener { SyncService.stop(this@MainActivity) } })
        root.addView(row)
        pairInfo = TextView(this).apply { setTextIsSelectable(true); typeface = android.graphics.Typeface.MONOSPACE; textSize = 13f }
        root.addView(pairInfo)
        root.addView(TextView(this).apply { text = "Trusted Wi-Fi networks (comma separated)"; setPadding(0, pad, 0, 0) })
        ssidInfo = TextView(this).apply { alpha = 0.7f }
        root.addView(ssidInfo)
        val wifiRow = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
        trustedInput = EditText(this).apply {
            inputType = InputType.TYPE_CLASS_TEXT; hint = "Home, Office"
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setText(Wifi.trustedSsids(this@MainActivity).joinToString(", "))
        }
        wifiRow.addView(trustedInput)
        wifiRow.addView(Button(this).apply { text = "Save"; setOnClickListener { Wifi.setTrustedSsids(this@MainActivity, trustedInput.text.split(",").map { it.trim() }.filter { it.isNotEmpty() }); renderSync() } })
        wifiRow.addView(Button(this).apply { text = "Add current"; setOnClickListener {
            val cur = Wifi.ssid(this@MainActivity) ?: return@setOnClickListener
            val list = (Wifi.trustedSsids(this@MainActivity) + cur).distinct()
            Wifi.setTrustedSsids(this@MainActivity, list); trustedInput.setText(list.joinToString(", ")); renderSync()
        } })
        root.addView(wifiRow)
        root.addView(TextView(this).apply { text = "Paired computers"; setPadding(0, pad, 0, 0) })
        computers = LinearLayout(this).apply { orientation = LinearLayout.VERTICAL }
        root.addView(computers)
    }

    private fun renderSync() {
        syncStatus.text = SyncService.status
        pairInfo.text = SyncService.pairingText ?: ""
        pairInfo.visibility = if (SyncService.pairingText == null) View.GONE else View.VISIBLE
        val ssid = Wifi.ssid(this)
        ssidInfo.text = when {
            !Wifi.locationGranted(this) -> "Allow Location (and Nearby devices) so the app can read the Wi-Fi name; until then only Sync now works."
            ssid == null -> "Not on Wi-Fi, or the network name is hidden by Android (is Location on?)."
            Wifi.trusted(this) -> "On \"$ssid\" (trusted)"
            else -> "On \"$ssid\" (not trusted: automatic windows stay closed)"
        }
        computers.removeAllViews()
        val list = pairing.list()
        if (list.isEmpty()) computers.addView(TextView(this).apply { text = "None yet. Tap Pair a computer, then run: python3 tools/pull_trips.py pair"; alpha = 0.7f })
        for (c in list) {
            val r = LinearLayout(this).apply { orientation = LinearLayout.HORIZONTAL }
            r.addView(TextView(this).apply {
                text = "${c.name} · since ${java.text.DateFormat.getDateInstance().format(java.util.Date(c.createdAt))}"
                layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            })
            r.addView(Button(this).apply { text = "Revoke"; setOnClickListener { pairing.revoke(c.id); renderSync() } })
            computers.addView(r)
        }
    }

    private val refresh = object : Runnable { override fun run() { renderSync(); handler.postDelayed(this, 2000) } }

    override fun onResume() {
        super.onResume()
        BridgeService.onStatus = { s -> runOnUiThread { status.text = s; tripsInfo.text = tripStore.summary() } }
        SyncService.onStatus = { _ -> runOnUiThread { renderSync() } }
        status.text = BridgeService.status
        tripsInfo.text = tripStore.summary()
        loadDevices()
        handler.post(refresh)
    }

    override fun onPause() { BridgeService.onStatus = null; SyncService.onStatus = null; handler.removeCallbacks(refresh); super.onPause() }

    private fun requestPermissions() {
        val wanted = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) wanted += Manifest.permission.BLUETOOTH_CONNECT
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        wanted += Manifest.permission.ACCESS_FINE_LOCATION                 // only to read the Wi-Fi name for "trusted Wi-Fi"
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.NEARBY_WIFI_DEVICES
        val missing = wanted.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) { loadDevices(); renderSync() }

    @Suppress("MissingPermission")
    private fun loadDevices() {
        if (Build.VERSION.SDK_INT >= 31 && checkSelfPermission(Manifest.permission.BLUETOOTH_CONNECT) != PackageManager.PERMISSION_GRANTED) {
            status.text = "Allow the Nearby devices permission to list paired adapters."; return
        }
        val adapter = (getSystemService(BLUETOOTH_SERVICE) as BluetoothManager).adapter
        val bonded = adapter?.bondedDevices?.map { (it.name ?: it.address) to it.address } ?: emptyList()
        devices = bonded.sortedBy { if (it.first.contains("OBD", true) || it.first.contains("ELM", true) || it.first.contains("V-LINK", true)) 0 else 1 }
        spinner.adapter = ArrayAdapter(this, android.R.layout.simple_spinner_dropdown_item, devices.map { "${it.first}  (${it.second})" })
        val saved = getSharedPreferences("bridge", MODE_PRIVATE).getString("mac", null)
        val idx = devices.indexOfFirst { it.second == saved }
        if (idx >= 0) spinner.setSelection(idx)
        spinner.visibility = if (devices.isEmpty()) View.GONE else View.VISIBLE
        if (devices.isEmpty()) status.text = "No paired Bluetooth devices. Pair the adapter in Android settings first."
    }

    private fun start() {
        val pick = devices.getOrNull(spinner.selectedItemPosition) ?: return
        getSharedPreferences("bridge", MODE_PRIVATE).edit().putString("mac", pick.second).apply()
        val intent = Intent(this, BridgeService::class.java).putExtra(BridgeService.EXTRA_MAC, pick.second)
        if (Build.VERSION.SDK_INT >= 26) startForegroundService(intent) else startService(intent)
    }
}
