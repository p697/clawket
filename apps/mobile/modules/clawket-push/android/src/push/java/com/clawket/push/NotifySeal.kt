package com.clawket.push

import com.google.crypto.tink.subtle.ChaCha20Poly1305
import java.security.SecureRandom

/** Tink keeps the same authenticated format on API 24–27, where there is no platform cipher. */
internal object NotifySeal {
  private val secure = SecureRandom()
  fun random(size: Int) = ByteArray(size).also { secure.nextBytes(it) }
  private fun purpose(kid: String, use: String) = "clawket-push/1|$use|$kid".toByteArray()
  fun open(key: ByteArray, kid: String, use: String, box: ByteArray): ByteArray {
    require(box.size in 28..16384)
    return ChaCha20Poly1305(key).decrypt(box, purpose(kid, use))
  }
  fun action(key: ByteArray, kid: String, input: ByteArray): ByteArray {
    val bytes = input + ByteArray((256 - input.size % 256) % 256) { 32 }
    require(bytes.size + 36 <= 16384)
    return ChaCha20Poly1305(key).encrypt(bytes, purpose(kid, "up"))
  }
}
