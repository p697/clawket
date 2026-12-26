package com.clawket.client

import android.content.Context
import android.os.Build
import android.view.WindowInsets
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import android.webkit.WebView
import android.webkit.WebSettings
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ClawketClientModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ClawketClient")
    View(ClientSurface::class) {}

    // Overlap the WebView provider's process initialization with the native app's setup.
    // Uses the same fallback as AndroidX async startup. No WebView, URL or storage access.
    Function("warm") {
      val application = appContext.reactContext?.applicationContext
      if (application != null && Build.VERSION.SDK_INT >= 26) {
        appContext.backgroundCoroutineScope.launch(Dispatchers.IO) {
          runCatching { WebSettings.getDefaultUserAgent(application) }
        }
      }
      Unit
    }

    Function("page") {
      if (Build.VERSION.SDK_INT < 26) null
      else runCatching {
        val assets = appContext.reactContext?.assets ?: return@runCatching null
        assets.open("client/index.html").close()
        val provider = WebView.getCurrentWebViewPackage()?.versionName ?: return@runCatching null
        val root = "file:///android_asset/client/"
        mapOf("uri" to root + "index.html", "root" to root, "provider" to provider)
      }.getOrNull()
    }
  }
}

// The page receives the final IME and system insets in CSS pixels from the keyboard and safe-area
// providers above this view. Do not let WebView apply a second adjustment of the visual viewport.
class ClientSurface(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override fun dispatchApplyWindowInsets(insets: WindowInsets): WindowInsets = insets
}
