package com.clawket.push

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class ClawketPushModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("ClawketPush")
    Constants("available" to false, "why" to "build")
  }
}
