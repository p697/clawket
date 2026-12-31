package com.clawket.push

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.core.app.NotificationCompat
import androidx.core.app.RemoteInput
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService
import org.json.JSONObject

class ClawketMessagingService : ExpoFirebaseMessagingService() {
  override fun onCreate() {
    prepareFirebase(applicationContext)
    super.onCreate()
  }

  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val fields = remoteMessage.data
    val kid = fields["kid"] ?: return super.onMessageReceived(remoteMessage)
    val sealed = fields["c"] ?: return
    val source = runCatching { PushKeys.get(this, kid) }.getOrNull() ?: return
    val row = runCatching { source.read("down", sealed.bytes()) }.getOrNull()
    if (fields["tidy"] == "1") {
      val keep = row?.optJSONArray("keep") ?: return
      val at = row.optLong("at")
      Notices.remove(this) { room, keys, time ->
        room == source.room && time > 0L && time <= at && keys.isNotEmpty() &&
          (0 until keep.length()).none { keep.optString(it) in keys }
      }
      return
    }
    Notices.show(this, source, row ?: JSONObject(), fields)
  }
}

internal object Notices {
  private const val PREFIX = "clawket.notice."
  fun remove(context: Context, match: (String, List<String>, Long) -> Boolean) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    manager.activeNotifications.forEach { row ->
      if (row.tag?.startsWith(PREFIX) != true) return@forEach
      val meta = row.notification.extras
      val room = meta.getString("ckRoom") ?: return@forEach
      if (match(room, meta.getStringArray("ckKeys")?.toList().orEmpty(), meta.getLong("ckAt"))) manager.cancel(row.tag, row.id)
    }
  }

  private fun requestCode() = java.nio.ByteBuffer.wrap(NotifySeal.random(4)).int

  @Suppress("MissingPermission")
  fun show(context: Context, source: PushKey, row: JSONObject, fields: Map<String, String>, draft: String? = null) {
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    if (!manager.areNotificationsEnabled()) return
    val loud = fields["loud"] == "1"
    val channel = PREFIX + if (loud) "need" else "done"
    if (Build.VERSION.SDK_INT >= 26) {
      val label = context.getString(if (loud) R.string.clawket_need else R.string.clawket_done)
      manager.createNotificationChannel(NotificationChannel(channel, label,
        if (loud) NotificationManager.IMPORTANCE_HIGH else NotificationManager.IMPORTANCE_DEFAULT))
    }
    val key = row.optString("k")
    val keys = row.optJSONArray("ks")?.let { array ->
      Array(array.length()) { index -> array.optString(index) }
    } ?: arrayOf(key)
    val tag = PREFIX + source.room + "." + (fields["same"] ?: source.kid)
    val open = Intent(context, NoticeOpenActivity::class.java).putExtra("kid", source.kid)
      .putExtra("key", key).putExtra("draft", draft)
    val text = row.optString("b", context.getString(R.string.clawket_other))
    val icon = android.R.drawable.stat_notify_chat
    val builder = NotificationCompat.Builder(context, channel)
      .setSmallIcon(icon).setAutoCancel(true).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
      .setContentTitle(row.optString("t", context.applicationInfo.loadLabel(context.packageManager).toString()))
      .setContentText(text).setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setContentIntent(PendingIntent.getActivity(context, requestCode(), open, PendingIntent.FLAG_IMMUTABLE))
      .setSilent(fields["sound"] != "1")
      .setExtras(Bundle().apply { putString("ckRoom", source.room); putStringArray("ckKeys", keys); putLong("ckAt", row.optLong("at")) })
    fields["thread"]?.let { builder.setGroup(PREFIX + it) }
    fields["badge"]?.toIntOrNull()?.let { builder.setNumber(it.coerceAtLeast(0)) }
    fun add(id: String, title: String, reply: Boolean) {
      if (id.isEmpty() || title.isEmpty() || key.isEmpty() || row.optString("n").isEmpty()) return
      val intent = Intent(context, ActionReceiver::class.java)
        .putExtra("kid", source.kid).putExtra("key", key).putExtra("nonce", row.getString("n"))
        .putExtra("action", id).putExtra("tag", tag)
      val mutable = if (reply && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE
        else if (reply) 0 else PendingIntent.FLAG_IMMUTABLE
      val pending = PendingIntent.getBroadcast(context, requestCode(), intent, PendingIntent.FLAG_ONE_SHOT or mutable)
      val action = NotificationCompat.Action.Builder(icon, title, pending).setAuthenticationRequired(true)
      if (reply) action.addRemoteInput(RemoteInput.Builder("answer").setLabel(title).build())
      builder.addAction(action.build())
    }
    row.optJSONArray("acts")?.let { list ->
      for (i in 0 until minOf(3, list.length())) {
        val item = list.optJSONObject(i) ?: continue
        add(item.optString("id"), item.optString("name"), false)
      }
    }
    if (row.has("say")) add("say", row.optString("say"), true)
    manager.notify(tag, 1, builder.build())
    if (row.optBoolean("test")) Arrivals.tell?.invoke()
  }
}
