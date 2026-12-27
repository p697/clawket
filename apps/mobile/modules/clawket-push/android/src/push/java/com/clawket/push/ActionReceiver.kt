package com.clawket.push

import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.RemoteInput
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequest
import androidx.work.OutOfQuotaPolicy
import androidx.work.WorkManager
import androidx.work.Worker
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import org.json.JSONObject
import java.net.URL
import javax.net.ssl.HttpsURLConnection

class ActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (context.getSystemService(KeyguardManager::class.java)?.isDeviceLocked != false) return
    val source = runCatching { PushKeys.get(context, intent.getStringExtra("kid") ?: return) }.getOrNull() ?: return
    val action = intent.getStringExtra("action") ?: return
    val key = intent.getStringExtra("key") ?: return
    val nonce = intent.getStringExtra("nonce") ?: return
    val tag = intent.getStringExtra("tag") ?: return
    val id = NotifySeal.random(18).web()
    val value = JSONObject().put("v", 1).put("at", System.currentTimeMillis()).put("id", id)
      .put("k", key).put("n", nonce).put("do", action)
    if (action == "say") {
      val text = RemoteInput.getResultsFromIntent(intent)?.getCharSequence("answer")?.toString() ?: return
      if (text.isBlank()) return
      value.put("text", text)
    }
    val box = runCatching { NotifySeal.action(source.key, source.kid, value.toString().toByteArray()) }.getOrNull()
    if (box == null || box.size > 6800) {
      undelivered(context, source, value)
      return
    }
    // WorkManager only keeps the sealed body. A retry replays exactly the same submission id.
    val work = OneTimeWorkRequest.Builder(ReplyWorker::class.java)
      .setInputData(workDataOf("kid" to source.kid, "box" to box.web()))
      .apply { if (Build.VERSION.SDK_INT >= 31) setExpedited(OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST) }.build()
    WorkManager.getInstance(context).enqueueUniqueWork(id, ExistingWorkPolicy.KEEP, work)
    context.getSystemService(NotificationManager::class.java)?.cancel(tag, 1)
  }
}

private fun undelivered(context: Context, source: PushKey, value: JSONObject, reason: Int = R.string.clawket_not_sent) {
  val row = JSONObject().put("b", context.getString(reason)).put("k", value.getString("k"))
  Notices.show(context, source, row, mapOf("same" to value.getString("id")), value.optString("text").ifBlank { null })
}

class ReplyWorker(context: Context, params: WorkerParameters) : Worker(context, params) {
  override fun doWork(): Result {
    val kid = inputData.getString("kid") ?: return Result.failure()
    val box = inputData.getString("box")?.bytes() ?: return Result.failure()
    val source = PushKeys.get(applicationContext, kid) ?: return Result.failure()
    val draft = source.read("up", box)
    var reason = R.string.clawket_unsure
    val request = URL(source.relay + "/v1/act/" + source.room).openConnection() as HttpsURLConnection
    try {
      request.requestMethod = "POST"
      request.doOutput = true
      request.connectTimeout = 5000
      request.readTimeout = 7000
      request.instanceFollowRedirects = false
      request.setRequestProperty("Content-Type", "application/octet-stream")
      request.outputStream.use { it.write(kid.bytes() + box) }
      if (request.responseCode == 200) {
        val bytes = request.inputStream.use { stream ->
          val bytes = ByteArray(16385)
          var total = 0
          while (total < bytes.size) {
            val read = stream.read(bytes, total, bytes.size - total)
            if (read < 0) break
            total += read
          }
          bytes.copyOf(total)
        }
        val result = source.read("back", bytes)
        if (result.optString("id") == draft.getString("id")) {
          if (result.optBoolean("ok")) return Result.success()
          reason = when (result.optString("how")) {
            "gone" -> R.string.clawket_handled
            "no" -> R.string.clawket_not_sent
            else -> R.string.clawket_unsure
          }
        }
      } else if (request.responseCode == 504 && runAttemptCount == 0) return Result.retry()
      else if (request.responseCode in listOf(429, 503)) reason = R.string.clawket_not_sent
    } catch (_: Exception) {
      if (runAttemptCount == 0) return Result.retry()
    } finally { request.disconnect() }
    undelivered(applicationContext, source, draft, reason)
    return Result.failure()
  }
}
