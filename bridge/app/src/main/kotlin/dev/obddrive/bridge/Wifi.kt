package dev.obddrive.bridge

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import android.os.Build
import java.net.Inet4Address
import java.net.InetAddress

/** Wi-Fi facts the sync window needs: the interface address to bind to and whether the current network is trusted. */
object Wifi {
    private const val PREF_TRUSTED = "trustedSsids"
    private const val PREF_LAST_SSID = "lastSsid"
    private const val PREF_LAST_SSID_AT = "lastSsidAt"
    private const val LAST_SSID_MAX_AGE_MS = 24 * 3600 * 1000L

    /** IPv4 address of the active Wi-Fi link, or null when the phone is on cellular or offline. */
    fun address(ctx: Context): InetAddress? {
        val cm = ctx.getSystemService(ConnectivityManager::class.java) ?: return null
        val net = cm.activeNetwork ?: return null
        val caps = cm.getNetworkCapabilities(net) ?: return null
        if (!caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) return null
        val lp = cm.getLinkProperties(net) ?: return null
        return lp.linkAddresses.map { it.address }.firstOrNull { it is Inet4Address && !it.isLoopbackAddress }
    }

    fun locationGranted(ctx: Context): Boolean =
        ctx.checkSelfPermission(Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED &&
            (Build.VERSION.SDK_INT < 33 || ctx.checkSelfPermission(Manifest.permission.NEARBY_WIFI_DEVICES) == PackageManager.PERMISSION_GRANTED)

    /**
     * Current SSID, or null when unknown (no permission, location off, not on Wi-Fi). Android redacts the name while
     * the app is in the background, so the last name read in the foreground is reused for up to a day while Wi-Fi is up.
     */
    @Suppress("DEPRECATION")
    fun ssid(ctx: Context): String? {
        if (!locationGranted(ctx) || address(ctx) == null) return null
        val prefs = ctx.getSharedPreferences("bridge", Context.MODE_PRIVATE)
        val wm = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
        val raw = runCatching { wm?.connectionInfo?.ssid }.getOrNull()
        val s = raw?.trim()?.removeSurrounding("\"") ?: ""
        if (s.isNotEmpty() && !s.contains("unknown ssid", ignoreCase = true)) {
            prefs.edit().putString(PREF_LAST_SSID, s).putLong(PREF_LAST_SSID_AT, System.currentTimeMillis()).apply()
            return s
        }
        val cached = prefs.getString(PREF_LAST_SSID, null) ?: return null
        return if (System.currentTimeMillis() - prefs.getLong(PREF_LAST_SSID_AT, 0L) <= LAST_SSID_MAX_AGE_MS) cached else null
    }

    fun trustedSsids(ctx: Context): List<String> =
        (ctx.getSharedPreferences("bridge", Context.MODE_PRIVATE).getString(PREF_TRUSTED, "") ?: "").split(",").map { it.trim() }.filter { it.isNotEmpty() }

    fun setTrustedSsids(ctx: Context, list: List<String>) =
        ctx.getSharedPreferences("bridge", Context.MODE_PRIVATE).edit().putString(PREF_TRUSTED, list.joinToString(",")).apply()

    /** Automatic windows open only on a trusted network. Without location permission the SSID is unknown, so never. */
    fun trusted(ctx: Context): Boolean {
        val s = ssid(ctx) ?: return false
        return trustedSsids(ctx).any { it.equals(s, ignoreCase = true) }
    }
}
