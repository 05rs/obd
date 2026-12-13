package dev.obddrive.bridge

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.math.BigInteger
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.MessageDigest
import java.security.cert.X509Certificate
import java.util.Date
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import javax.security.auth.x500.X500Principal

/**
 * The sync server's identity: an RSA key pair generated once inside AndroidKeyStore with a self-signed certificate.
 * Computers pin the certificate's SHA-256 fingerprint at pairing time, so the chain never needs a CA.
 */
object ServerCert {
    private const val ALIAS = "obd-bridge-lan-v2"       // v1 keys lacked DIGEST_NONE, which the TLS stack needs to sign
    private const val OLD_ALIAS = "obd-bridge-lan"
    private const val TWENTY_YEARS_MS = 20L * 365 * 24 * 3600 * 1000

    @Synchronized
    fun keyStore(): KeyStore {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        if (ks.containsAlias(OLD_ALIAS)) runCatching { ks.deleteEntry(OLD_ALIAS) }
        if (!ks.containsAlias(ALIAS)) {
            val now = System.currentTimeMillis()
            val spec = KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY or KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            )
                .setKeySize(2048)
                // DIGEST_NONE: Conscrypt hands the TLS stack's pre-hashed data to the key as NONEwithRSA
                .setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256, KeyProperties.DIGEST_SHA384, KeyProperties.DIGEST_SHA512, KeyProperties.DIGEST_SHA1)
                .setSignaturePaddings(KeyProperties.SIGNATURE_PADDING_RSA_PKCS1, KeyProperties.SIGNATURE_PADDING_RSA_PSS)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_RSA_PKCS1)   // NONE is refused as non-randomised encryption
                .setCertificateSubject(X500Principal("CN=OBD Bridge"))
                .setCertificateSerialNumber(BigInteger.valueOf(now))
                .setCertificateNotBefore(Date(now - 24 * 3600 * 1000L))
                .setCertificateNotAfter(Date(now + TWENTY_YEARS_MS))
                .build()
            KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_RSA, "AndroidKeyStore").apply { initialize(spec) }.generateKeyPair()
        }
        return ks
    }

    fun certificate(): X509Certificate = keyStore().getCertificate(ALIAS) as X509Certificate

    /** "AB:CD:…" SHA-256 of the DER certificate, as shown on the pairing screen and pinned by the computer. */
    fun fingerprint(): String = MessageDigest.getInstance("SHA-256").digest(certificate().encoded).joinToString(":") { "%02X".format(it) }

    fun fingerprintShort(): String = fingerprint().replace(":", "").lowercase().take(16)

    fun sslContext(): SSLContext {
        val kmf = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(keyStore(), null) }
        return SSLContext.getInstance("TLS").apply { init(kmf.keyManagers, null, null) }
    }
}
