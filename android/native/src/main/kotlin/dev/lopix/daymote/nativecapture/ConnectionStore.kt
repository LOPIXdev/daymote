package dev.lopix.daymote.nativecapture

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import dev.lopix.daymote.core.CaptureApi
import dev.lopix.daymote.core.CaptureApiConfig
import java.io.DataInputStream
import java.io.DataOutputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

class DeviceConnection(url: String, internal val token: String, allowDebugHttp: Boolean) {
    private val config = CaptureApiConfig(url, token, allowDebugHttp)
    val url = config.canonicalBaseUrl
    val role = config.role
    val scope: String = MessageDigest.getInstance("SHA-256")
        .digest("daymote-outbox-v2\u0000${this.url}\u0000${config.ownerId}".encodeToByteArray())
        .joinToString("") { "%02x".format(it) }
    internal val mediaAuthKey: String by lazy {
        MessageDigest.getInstance("SHA-256").digest(token.encodeToByteArray()).joinToString("") { "%02x".format(it) }
    }

    fun client() = CaptureApi(config)

    override fun equals(other: Any?): Boolean = other is DeviceConnection &&
        scope == other.scope && MessageDigest.isEqual(token.encodeToByteArray(), other.token.encodeToByteArray())
    override fun hashCode(): Int = scope.hashCode()
}

interface ConnectionStore {
    fun load(): DeviceConnection?
    fun save(connection: DeviceConnection)
    fun forget()
}

internal class KeystoreConnectionStore(
    context: Context,
    private val keyAlias: String,
    private val allowDebugHttp: Boolean,
) : ConnectionStore {
    private val file = AtomicFile(File(context.noBackupFilesDir, "daymote_connection"))

    @Synchronized
    override fun load(): DeviceConnection? {
        val input = try {
            DataInputStream(file.openRead())
        } catch (error: FileNotFoundException) {
            if (file.baseFile.exists()) throw error
            return null
        }
        return input.use {
            val savedUrl = it.readUTF()
            val iv = ByteArray(12).also(it::readFully)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(create = false), GCMParameterSpec(128, iv))
            cipher.updateAAD(savedUrl.encodeToByteArray())
            val token = cipher.doFinal(it.readBytes()).decodeToString()
            // SP1 queues lack a verified owner ID. Keep their rows isolated.
            if (legacyToken.matches(token)) null else DeviceConnection(savedUrl, token, allowDebugHttp)
        }
    }

    @Synchronized
    override fun save(connection: DeviceConnection) {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key(create = true))
        cipher.updateAAD(connection.url.encodeToByteArray())
        val encrypted = cipher.doFinal(connection.token.encodeToByteArray())
        val output = file.startWrite()
        try {
            DataOutputStream(output).apply {
                writeUTF(connection.url)
                write(cipher.iv)
                write(encrypted)
                flush()
            }
            file.finishWrite(output)
        } catch (error: Exception) {
            file.failWrite(output)
            throw error
        }
    }

    @Synchronized
    override fun forget() {
        file.delete()
        if (file.baseFile.exists()) throw IOException("Could not remove connection.")
    }

    private fun key(create: Boolean): SecretKey {
        val keys = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val existing = keys.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing
        check(create) { "Connection key unavailable." }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(keyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .build())
            generateKey()
        }
    }

    private companion object {
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        val legacyToken = Regex("[A-Za-z0-9_-]{43,128}")
    }
}
