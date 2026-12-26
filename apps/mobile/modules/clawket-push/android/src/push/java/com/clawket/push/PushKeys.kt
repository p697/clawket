package com.clawket.push

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import org.json.JSONObject
import java.io.File
import java.net.URI
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

private const val FLAGS = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP
internal fun ByteArray.web() = Base64.encodeToString(this, FLAGS)
internal fun String.bytes() = Base64.decode(this, FLAGS)

internal data class PushKey(val kid: String, val key: ByteArray, val room: String, val relay: String) {
  fun read(use: String, sealed: ByteArray) = JSONObject(String(NotifySeal.open(key, kid, use, sealed), Charsets.UTF_8))
}

internal object PushKeys {
  private const val ALIAS = "clawket.notice.v1"
  private fun key(): SecretKey {
    val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
    (store.getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
    return generator.generateKey()
  }
  private fun file(context: Context) = AtomicFile(File(context.noBackupFilesDir, ALIAS))
  private fun read(context: Context): JSONObject {
    val source = file(context)
    if (!source.baseFile.exists()) return JSONObject()
    val data = source.readFully()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOfRange(0, 12)))
    val saved = JSONObject(String(cipher.doFinal(data.copyOfRange(12, data.size)), Charsets.UTF_8))
    saved.keys().asSequence().toList().forEach { id ->
      if (saved.getJSONObject(id).optLong("until", Long.MAX_VALUE) < System.currentTimeMillis()) saved.remove(id)
    }
    return saved
  }
  private fun write(context: Context, value: JSONObject) {
    val target = file(context)
    if (value.length() == 0) return target.delete()
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val bytes = cipher.iv + cipher.doFinal(value.toString().toByteArray())
    val out = target.startWrite()
    try { out.write(bytes); target.finishWrite(out) }
    catch (error: Exception) { target.failWrite(out); throw error }
  }

  @Synchronized fun get(context: Context, kid: String): PushKey? {
    val row = read(context).optJSONObject(kid) ?: return null
    return PushKey(kid, row.getString("key").bytes(), row.getString("room"), row.getString("relay"))
  }

  @Synchronized fun rotate(context: Context, room: String, relay: String): Map<String, String> {
    require(Regex("[A-Za-z0-9_-]{22}").matches(room))
    val origin = URI(relay)
    require(origin.scheme in listOf("https", "wss") && origin.host != null && origin.userInfo == null)
    val saved = read(context)
    saved.keys().forEach { id ->
      val row = saved.getJSONObject(id)
      if (row.getString("room") == room && !row.has("until")) row.put("until", System.currentTimeMillis() + 86_400_000L)
    }
    val kid = NotifySeal.random(8).web()
    val secret = NotifySeal.random(32).web()
    saved.put(kid, JSONObject().put("room", room).put("relay", "https://" + origin.rawAuthority).put("key", secret))
    write(context, saved)
    return mapOf("kid" to kid, "key" to secret)
  }

  @Synchronized fun retain(context: Context, rooms: List<String>) {
    if (rooms.isEmpty()) return file(context).delete()
    val saved = read(context)
    val remove = saved.keys().asSequence().filter { saved.getJSONObject(it).getString("room") !in rooms }.toList()
    if (remove.isEmpty()) return
    remove.forEach { saved.remove(it) }
    write(context, saved)
  }
}
