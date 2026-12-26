package com.clawket.client

import android.os.Build
import android.webkit.WebView
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ClawketClientModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ClawketClient")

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
