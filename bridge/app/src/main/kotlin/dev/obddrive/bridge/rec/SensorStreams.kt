package dev.obddrive.bridge.rec

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.os.BatteryManager
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.os.StatFs
import org.json.JSONArray
import org.json.JSONObject

/**
 * Native streams for a trip: fused IMU at the accelerometer rate (100 Hz target), barometer at 10 Hz, GPS fixes at
 * 1 Hz from LocationManager, device state every 10 s, and a sensor_meta row at start. Started and stopped with the trip.
 */
class SensorStreams(private val ctx: Context, private val rec: TripRecorder) : SensorEventListener, LocationListener {
    companion object {
        const val IMU_PERIOD_US = 10_000
        const val BARO_PERIOD_US = 100_000
        const val DEVICE_EVERY_MS = 10_000L
        const val FIX_EVERY_MS = 1000L
    }

    private val sm = ctx.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
    private val lm = ctx.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
    private val handler = Handler(Looper.getMainLooper())
    private val gyro = FloatArray(3)
    private val quat = floatArrayOf(0f, 0f, 0f, 1f)
    private var running = false
    private val deviceTick = object : Runnable { override fun run() { if (!running) return; deviceRow(); handler.postDelayed(this, DEVICE_EVERY_MS) } }

    fun start() {
        if (running) return
        running = true
        rec.row("sensor_meta", sensorMeta())
        sm?.let { s ->
            listOf(Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_GAME_ROTATION_VECTOR).forEach { type ->
                s.getDefaultSensor(type)?.let { s.registerListener(this, it, IMU_PERIOD_US) }
            }
            s.getDefaultSensor(Sensor.TYPE_PRESSURE)?.let { s.registerListener(this, it, BARO_PERIOD_US) }
        }
        startLocation()
        handler.post(deviceTick)
    }

    fun stop() {
        if (!running) return
        running = false
        handler.removeCallbacks(deviceTick)
        sm?.unregisterListener(this)
        runCatching { lm?.removeUpdates(this) }
    }

    private fun sensorMeta(): JSONObject {
        val arr = JSONArray()
        sm?.let { s ->
            for (type in listOf(Sensor.TYPE_ACCELEROMETER, Sensor.TYPE_GYROSCOPE, Sensor.TYPE_GAME_ROTATION_VECTOR, Sensor.TYPE_PRESSURE, Sensor.TYPE_MAGNETIC_FIELD, Sensor.TYPE_LIGHT)) {
                val d = s.getDefaultSensor(type) ?: continue
                arr.put(JSONObject().put("type", type).put("name", d.name).put("vendor", d.vendor).put("range", d.maximumRange.toDouble())
                    .put("res", d.resolution.toDouble()).put("min_us", d.minDelay).put("max_us", d.maxDelay))
            }
        }
        return JSONObject().put("sensors", arr).put("location", if (hasLocationPermission()) "granted" else "denied")
            .put("model", "${Build.MANUFACTURER} ${Build.MODEL}").put("android", Build.VERSION.SDK_INT)
    }

    override fun onSensorChanged(e: SensorEvent) {
        when (e.sensor.type) {
            Sensor.TYPE_GYROSCOPE -> { gyro[0] = e.values[0]; gyro[1] = e.values[1]; gyro[2] = e.values[2] }
            Sensor.TYPE_GAME_ROTATION_VECTOR -> {
                quat[0] = e.values[0]; quat[1] = e.values[1]; quat[2] = e.values[2]
                quat[3] = if (e.values.size > 3) e.values[3] else Math.sqrt(maxOf(0.0, 1.0 - (quat[0] * quat[0] + quat[1] * quat[1] + quat[2] * quat[2]).toDouble())).toFloat()
            }
            Sensor.TYPE_ACCELEROMETER -> rec.imu(ImuEncoder.Sample(e.timestamp, e.values.copyOf(3), gyro.copyOf(), quat.copyOf()))
            Sensor.TYPE_PRESSURE -> rec.row("baro", JSONObject().put("hpa", r3(e.values[0].toDouble())), nsOverride = e.timestamp)
        }
    }

    override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) {
        sensor?.let { rec.row("sensor_acc", JSONObject().put("type", it.type).put("acc", accuracy)) }
    }

    private fun hasLocationPermission() = ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED

    @Suppress("MissingPermission")
    private fun startLocation() {
        val m = lm ?: return
        if (!hasLocationPermission()) return
        runCatching { m.requestLocationUpdates(LocationManager.GPS_PROVIDER, FIX_EVERY_MS, 0f, this, Looper.getMainLooper()) }
            .onFailure { rec.row("err", JSONObject().put("where", "location").put("msg", it.message ?: "failed")) }
    }

    override fun onLocationChanged(loc: Location) {
        val o = JSONObject().put("rx_ns", TripRecorder.ns())
            .put("lat", loc.latitude).put("lon", loc.longitude).put("alt", if (loc.hasAltitude()) r1(loc.altitude) else JSONObject.NULL)
            .put("acc", if (loc.hasAccuracy()) r1(loc.accuracy.toDouble()) else JSONObject.NULL)
            .put("vacc", if (loc.hasVerticalAccuracy()) r1(loc.verticalAccuracyMeters.toDouble()) else JSONObject.NULL)
            .put("spd", if (loc.hasSpeed()) r2(loc.speed.toDouble()) else JSONObject.NULL)
            .put("sacc", if (loc.hasSpeedAccuracy()) r2(loc.speedAccuracyMetersPerSecond.toDouble()) else JSONObject.NULL)
            .put("brg", if (loc.hasBearing()) r1(loc.bearing.toDouble()) else JSONObject.NULL)
            .put("bacc", if (loc.hasBearingAccuracy()) r1(loc.bearingAccuracyDegrees.toDouble()) else JSONObject.NULL)
            .put("prov", loc.provider ?: JSONObject.NULL).put("mock", if (Build.VERSION.SDK_INT >= 31) loc.isMock else @Suppress("DEPRECATION") loc.isFromMockProvider)
            .put("utc_ms", loc.time)
        rec.row("fix", o, nsOverride = loc.elapsedRealtimeNanos)
    }

    @Deprecated("Deprecated in Java")
    override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
    override fun onProviderEnabled(provider: String) { rec.row("err", JSONObject().put("where", "location").put("msg", "$provider enabled")) }
    override fun onProviderDisabled(provider: String) { rec.row("err", JSONObject().put("where", "location").put("msg", "$provider disabled")) }

    private fun deviceRow() {
        val batt = ctx.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val level = batt?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1) ?: -1
        val scale = batt?.getIntExtra(BatteryManager.EXTRA_SCALE, 100) ?: 100
        val plugged = batt?.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) ?: 0
        val temp = batt?.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, -1) ?: -1
        val pm = ctx.getSystemService(Context.POWER_SERVICE) as? PowerManager
        val thermal = if (Build.VERSION.SDK_INT >= 29) pm?.currentThermalStatus ?: -1 else -1
        val stat = runCatching { StatFs(ctx.filesDir.path).availableBytes / (1024 * 1024) }.getOrDefault(-1L)
        rec.row("device", JSONObject()
            .put("bat", if (level >= 0) level * 100 / maxOf(1, scale) else JSONObject.NULL)
            .put("chg", plugged != 0).put("src", when (plugged) { BatteryManager.BATTERY_PLUGGED_AC -> "ac"; BatteryManager.BATTERY_PLUGGED_USB -> "usb"; BatteryManager.BATTERY_PLUGGED_WIRELESS -> "wireless"; 0 -> "none"; else -> "other" })
            .put("btemp", if (temp >= 0) temp / 10.0 else JSONObject.NULL).put("thermal", thermal)
            .put("screen", pm?.isInteractive ?: JSONObject.NULL).put("doze", if (Build.VERSION.SDK_INT >= 23) pm?.isDeviceIdleMode ?: false else false)
            .put("free_mb", stat))
    }

    private fun r1(x: Double) = Math.round(x * 10) / 10.0
    private fun r2(x: Double) = Math.round(x * 100) / 100.0
    private fun r3(x: Double) = Math.round(x * 1000) / 1000.0
}
