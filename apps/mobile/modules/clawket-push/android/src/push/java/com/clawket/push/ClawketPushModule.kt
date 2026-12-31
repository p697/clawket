package com.clawket.push

import android.app.Activity
import android.content.Context
import android.os.Bundle
import com.google.android.gms.common.ConnectionResult
import com.google.android.gms.common.GoogleApiAvailabilityLight
import com.google.firebase.FirebaseApp
import com.google.firebase.FirebaseOptions
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal fun prepareFirebase(context: Context) {
  if (FirebaseApp.getApps(context).any { it.name == FirebaseApp.DEFAULT_APP_NAME }) return
  FirebaseApp.initializeApp(context, FirebaseOptions.Builder()
    .setApplicationId(BuildConfig.FIREBASE_APP_ID)
    .setApiKey(BuildConfig.FIREBASE_API_KEY)
    .setProjectId(BuildConfig.FIREBASE_PROJECT_ID)
    .setGcmSenderId(BuildConfig.FIREBASE_SENDER_ID).build())
}

/** Firebase delivers through Google's services only, and many phones have none. Undefined: they work. */
private fun withoutGoogle(context: Context): String? =
  when (GoogleApiAvailabilityLight.getInstance().isGooglePlayServicesAvailable(context)) {
    ConnectionResult.SUCCESS -> null
    ConnectionResult.SERVICE_VERSION_UPDATE_REQUIRED, ConnectionResult.SERVICE_UPDATING, ConnectionResult.SERVICE_DISABLED -> "googleUpdate"
    else -> "google"
  }

/** A test that came while React runs. */
internal object Arrivals { @Volatile var tell: (() -> Unit)? = null }

private object Taps {
  private val pending = mutableListOf<Map<String, String>>()
  @Volatile var wake: (() -> Unit)? = null
  @Synchronized fun add(row: Map<String, String>) { pending.add(row); wake?.invoke() }
  @Synchronized fun take() = pending.toList().also { pending.clear() }
}

/** The entry activity is private. No data from a caller of the exported launcher becomes a draft. */
class NoticeOpenActivity : Activity() {
  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    val kid = intent.getStringExtra("kid")
    val push = kid?.let { runCatching { PushKeys.get(this, it) }.getOrNull() }
    if (push != null) {
      val row = mutableMapOf("room" to push.room)
      for (field in listOf("key", "draft")) intent.getStringExtra(field)?.let { row[field] = it }
      Taps.add(row)
    }
    packageManager.getLaunchIntentForPackage(packageName)?.let { startActivity(it) }
    finish()
  }
}

class ClawketPushModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext).applicationContext
  override fun definition() = ModuleDefinition {
    Name("ClawketPush")
    Constants {
      val why = withoutGoogle(context)
      mapOf("available" to (why == null), "why" to why, "environment" to "production")
    }
    Events("onOpening", "onArrived")
    OnCreate {
      Taps.wake = { sendEvent("onOpening", Bundle()) }
      Arrivals.tell = { sendEvent("onArrived", Bundle()) }
    }
    OnDestroy {
      Taps.wake = null
      Arrivals.tell = null
    }
    AsyncFunction("take") { Taps.take() }
    AsyncFunction("prepare") { prepareFirebase(context) }
    AsyncFunction("rotate") { room: String, relay: String -> PushKeys.rotate(context, room, relay) }
    AsyncFunction("retain") { rooms: List<String> ->
      PushKeys.retain(context, rooms)
      Notices.remove(context) { room, _, _ -> room !in rooms }
    }
    AsyncFunction("clear") { rows: List<Map<String, String>> ->
      Notices.remove(context) { room, keys, _ -> keys.isNotEmpty() && keys.all { key -> rows.any { it["room"] == room && it["key"] == key } } }
    }
  }
}
