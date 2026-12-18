package com.karyamas.absensi.terminal

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import java.security.KeyStore
import java.security.SecureRandom
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Wraps the random SQLCipher passphrase with an AES-256-GCM key stored in
 * Android Keystore (non-exportable; StrongBox requested when available).
 * Raw DEK is never persisted; only wrapped ciphertext + IV are kept.
 */
class SecureKeyManager(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("absensi_secure_keys", Context.MODE_PRIVATE)

    private fun keyStore(): KeyStore = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

    private fun getOrCreateWrappingKey(): SecretKey {
        val ks = keyStore()
        val existing = ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey
        return try {
            generateKey(strongBox = true)
        } catch (_: Throwable) {
            generateKey(strongBox = false)
        }
    }

    private fun generateKey(strongBox: Boolean): SecretKey {
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        val builder = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .setRandomizedEncryptionRequired(true)
        if (strongBox) {
            try { builder.setIsStrongBoxBacked(true) } catch (_: NoSuchMethodError) { }
        }
        gen.init(builder.build())
        return gen.generateKey()
    }

    @Synchronized
    fun getOrCreateDatabasePassphrase(): ByteArray {
        val stored = prefs.getString(KEY_WRAPPED_DEK, null)
        if (stored != null) {
            return unwrap(stored)
        }
        val dek = ByteArray(32)
        SecureRandom().nextBytes(dek)
        val wrapped = wrap(dek)
        prefs.edit().putString(KEY_WRAPPED_DEK, wrapped).apply()
        return dek
    }

    private fun wrap(plain: ByteArray): String {
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateWrappingKey())
        val iv = cipher.iv
        val ct = cipher.doFinal(plain)
        val enc = Base64.getEncoder()
        return enc.encodeToString(iv) + ":" + enc.encodeToString(ct)
    }

    private fun unwrap(stored: String): ByteArray {
        val parts = stored.split(":")
        require(parts.size == 2) { "Wrapped key format tidak valid" }
        val dec = Base64.getDecoder()
        val iv = dec.decode(parts[0])
        val ct = dec.decode(parts[1])
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateWrappingKey(), GCMParameterSpec(128, iv))
        return cipher.doFinal(ct)
    }

    companion object {
        private const val ALIAS = "absensi_terminal_dek_wrapper_v1"
        private const val KEY_WRAPPED_DEK = "wrapped_dek_v1"
    }
}
