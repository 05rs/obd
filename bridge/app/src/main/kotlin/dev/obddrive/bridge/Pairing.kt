package dev.obddrive.bridge

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.security.MessageDigest
import java.security.SecureRandom

data class PairedComputer(val id: String, val name: String, val tokenHash: String, val createdAt: Long)
data class PairingCode(val code: String, val expiresAt: Long, var attemptsLeft: Int)

/**
 * Paired computers hold a random 256-bit bearer token; only its SHA-256 is stored here. A pairing code is six digits,
 * valid for two minutes, single use, five attempts.
 */
class Pairing(context: Context) {
    companion object {
        const val CODE_TTL_MS = 2 * 60_000L
        const val CODE_ATTEMPTS = 5
        private const val KEY = "computers"
    }

    private val prefs = context.getSharedPreferences("pairing", Context.MODE_PRIVATE)
    private val random = SecureRandom()
    @Volatile var active: PairingCode? = null
        private set

    @Synchronized
    fun list(): List<PairedComputer> = runCatching {
        val arr = JSONArray(prefs.getString(KEY, "[]") ?: "[]")
        List(arr.length()) { i -> arr.getJSONObject(i).let { PairedComputer(it.getString("id"), it.getString("name"), it.getString("tokenHash"), it.getLong("createdAt")) } }
    }.getOrDefault(emptyList())

    @Synchronized
    private fun save(list: List<PairedComputer>) {
        val arr = JSONArray()
        list.forEach { arr.put(JSONObject().put("id", it.id).put("name", it.name).put("tokenHash", it.tokenHash).put("createdAt", it.createdAt)) }
        prefs.edit().putString(KEY, arr.toString()).apply()
    }

    fun open(): PairingCode {
        val code = PairingCode("%06d".format(random.nextInt(1_000_000)), System.currentTimeMillis() + CODE_TTL_MS, CODE_ATTEMPTS)
        active = code
        return code
    }

    fun close() { active = null }

    /** The computer's one chance to turn the code into a token. Returns null (and burns an attempt) on a wrong code. */
    @Synchronized
    fun redeem(code: String, name: String): String? {
        val a = active ?: return null
        if (System.currentTimeMillis() > a.expiresAt) { active = null; return null }
        if (!constantTimeEquals(a.code.toByteArray(), code.toByteArray())) {
            a.attemptsLeft -= 1
            if (a.attemptsLeft <= 0) active = null
            return null
        }
        active = null
        val token = ByteArray(32).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        val id = ByteArray(6).also { random.nextBytes(it) }.joinToString("") { "%02x".format(it) }
        save(list() + PairedComputer(id, name.take(40).ifBlank { "computer" }, sha256(token), System.currentTimeMillis()))
        return token
    }

    fun verify(token: String?): PairedComputer? {
        if (token.isNullOrEmpty()) return null
        val hash = sha256(token).toByteArray()
        return list().firstOrNull { constantTimeEquals(it.tokenHash.toByteArray(), hash) }
    }

    fun revoke(id: String) = save(list().filter { it.id != id })

    private fun sha256(s: String): String = MessageDigest.getInstance("SHA-256").digest(s.toByteArray()).joinToString("") { "%02x".format(it) }

    private fun constantTimeEquals(a: ByteArray, b: ByteArray): Boolean {
        if (a.size != b.size) return false
        var diff = 0
        for (i in a.indices) diff = diff or (a[i].toInt() xor b[i].toInt())
        return diff == 0
    }
}
