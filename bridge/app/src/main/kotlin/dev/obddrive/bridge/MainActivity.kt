package dev.obddrive.bridge

import android.Manifest
import android.app.Activity
import android.bluetooth.BluetoothManager
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Bundle
import android.view.View
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.LinearLayout
import android.widget.Spinner
import android.widget.TextView

/** One screen: pick the paired adapter, start/stop the bridge, read its status. */
class MainActivity : Activity() {
    private lateinit var status: TextView
    private lateinit var spinner: Spinner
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
        root.addView(TextView(this).apply {
            text = "If the adapter is missing above, pair it first in Android Bluetooth settings (PIN 1234 or 0000). " +
                "Close Car Scanner and other OBD apps: the adapter serves one app at a time."
            setPadding(0, pad, 0, 0); alpha = 0.7f
        })
        setContentView(root)
        requestPermissions()
    }

    override fun onResume() {
        super.onResume()
        BridgeService.onStatus = { s -> runOnUiThread { status.text = s } }
        status.text = BridgeService.status
        loadDevices()
    }

    override fun onPause() { BridgeService.onStatus = null; super.onPause() }

    private fun requestPermissions() {
        val wanted = mutableListOf<String>()
        if (Build.VERSION.SDK_INT >= 31) wanted += Manifest.permission.BLUETOOTH_CONNECT
        if (Build.VERSION.SDK_INT >= 33) wanted += Manifest.permission.POST_NOTIFICATIONS
        val missing = wanted.filter { checkSelfPermission(it) != PackageManager.PERMISSION_GRANTED }
        if (missing.isNotEmpty()) requestPermissions(missing.toTypedArray(), 1)
    }

    override fun onRequestPermissionsResult(requestCode: Int, permissions: Array<out String>, grantResults: IntArray) { loadDevices() }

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
