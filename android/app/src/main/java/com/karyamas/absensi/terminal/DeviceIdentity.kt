package com.karyamas.absensi.terminal

import android.content.Context
import android.os.Build
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.Signature
import java.util.UUID

/**
 * Device identity: UUID + non-exportable ECDSA P-256 key in Android Keystore.
 * Registration must be approved by an administrator before biometric package sync.
 */
class DeviceIdentity(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("absensi_device_identity", Context.MODE_PRIVATE)

    fun getOrCreateDeviceId(): String {
        val existing = prefs.getString("device_id", null)
        if (!existing.isNullOrBlank()) return existing
        val created = "device-" + UUID.randomUUID().toString()
        prefs.edit().putString("device_id", created).apply()
        return created
    }

    fun setEndpoint(endpoint: String) { prefs.edit().putString("terminal_endpoint", endpoint.trim().trimEnd('/')).apply() }
    fun endpoint(): String = prefs.getString("terminal_endpoint", "") ?: ""

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun getOrCreatePrivateKey(): PrivateKey {
        val ks = keyStore()
        val existing = ks.getKey(ALIAS, null) as? PrivateKey
        if (existing != null) return existing
        val gen = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, "AndroidKeyStore")
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN or KeyProperties.PURPOSE_VERIFY)
            .setAlgorithmParameterSpec(java.security.spec.ECGenParameterSpec("secp256r1"))
            .setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(false)
            .build()
        gen.initialize(spec)
        gen.generateKeyPair()
        return ks.getKey(ALIAS, null) as PrivateKey
    }

    fun publicKeyBase64Der(): String {
        getOrCreatePrivateKey()
        val cert = keyStore().getCertificate(ALIAS)
        return Base64.encodeToString(cert.publicKey.encoded, Base64.NO_WRAP)
    }

    fun signCanonicalBase64(canonical: String): String {
        val signer = Signature.getInstance("SHA256withECDSA")
        signer.initSign(getOrCreatePrivateKey())
        signer.update(canonical.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(signer.sign(), Base64.NO_WRAP)
    }

    fun platformInfo(): Map<String, Any?> = mapOf(
        "manufacturer" to Build.MANUFACTURER,
        "model" to Build.MODEL,
        "device" to Build.DEVICE,
        "androidRelease" to Build.VERSION.RELEASE,
        "sdkInt" to Build.VERSION.SDK_INT,
    )

    companion object { private const val ALIAS = "absensi_device_signing_key_v1" }
}
