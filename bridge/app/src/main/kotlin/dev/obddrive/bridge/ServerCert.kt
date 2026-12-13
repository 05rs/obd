package dev.obddrive.bridge

import android.content.Context
import java.io.File
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import java.security.cert.X509Certificate
import java.util.Date
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import org.bouncycastle.asn1.x500.X500Name
import org.bouncycastle.cert.jcajce.JcaX509CertificateConverter
import org.bouncycastle.cert.jcajce.JcaX509v3CertificateBuilder
import org.bouncycastle.operator.jcajce.JcaContentSignerBuilder

/**
 * The sync server's identity: a software RSA key pair with a self-signed certificate, generated once and kept in a
 * PKCS#12 file in the app's private storage (AndroidKeyStore-backed keys fail inside Conscrypt's TLS signing on some
 * phones). Computers pin the certificate's SHA-256 fingerprint at pairing time; the bearer token is the real secret.
 */
object ServerCert {
    private const val FILE = "lan-key.p12"
    private const val ALIAS = "obd-bridge-lan"
    private const val PREF_PASS = "lanKeyPass"
    private const val TWENTY_YEARS_MS = 20L * 365 * 24 * 3600 * 1000
    private const val DAY_MS = 24 * 3600 * 1000L

    @Synchronized
    fun keyStore(ctx: Context): KeyStore {
        val file = File(ctx.filesDir, FILE)
        val pass = password(ctx)
        val ks = KeyStore.getInstance("PKCS12")
        if (file.exists()) {
            val loaded = runCatching { file.inputStream().use { ks.load(it, pass) }; ks.containsAlias(ALIAS) }.getOrDefault(false)
            if (loaded) return ks
        }
        ks.load(null, null)
        val kp = KeyPairGenerator.getInstance("RSA").apply { initialize(2048, SecureRandom()) }.generateKeyPair()
        val now = Date()
        val name = X500Name("CN=OBD Bridge")
        val holder = JcaX509v3CertificateBuilder(name, BigInteger.valueOf(now.time), Date(now.time - DAY_MS), Date(now.time + TWENTY_YEARS_MS), name, kp.public)
            .build(JcaContentSignerBuilder("SHA256withRSA").build(kp.private))
        val cert = JcaX509CertificateConverter().getCertificate(holder)
        ks.setKeyEntry(ALIAS, kp.private, pass, arrayOf(cert))
        val tmp = File(ctx.filesDir, "$FILE.tmp")
        tmp.outputStream().use { ks.store(it, pass) }
        tmp.renameTo(file)
        return ks
    }

    private fun password(ctx: Context): CharArray {
        val prefs = ctx.getSharedPreferences("bridge", Context.MODE_PRIVATE)
        val existing = prefs.getString(PREF_PASS, null)
        if (existing != null) return existing.toCharArray()
        val fresh = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
        prefs.edit().putString(PREF_PASS, fresh).apply()
        return fresh.toCharArray()
    }

    fun certificate(ctx: Context): X509Certificate = keyStore(ctx).getCertificate(ALIAS) as X509Certificate

    /** "AB:CD:…" SHA-256 of the DER certificate, as shown on the pairing screen and pinned by the computer. */
    fun fingerprint(ctx: Context): String = MessageDigest.getInstance("SHA-256").digest(certificate(ctx).encoded).joinToString(":") { "%02X".format(it) }

    fun fingerprintShort(ctx: Context): String = fingerprint(ctx).replace(":", "").lowercase().take(16)

    fun sslContext(ctx: Context): SSLContext {
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(keyStore(ctx), password(ctx)) }
        return SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
    }
}
