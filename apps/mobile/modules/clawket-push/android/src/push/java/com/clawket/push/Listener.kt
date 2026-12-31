package com.clawket.push

/**
 * Who hears of a tap or a test while React runs. Leaving the app with Back and coming back makes a new module
 * before the old one is destroyed, so only the one that listens may stop listening.
 */
internal class Listener {
  private var owner: Any? = null
  private var opened: (() -> Unit)? = null
  private var arrived: (() -> Unit)? = null

  @Synchronized fun listen(by: Any, opened: () -> Unit, arrived: () -> Unit) {
    owner = by
    this.opened = opened
    this.arrived = arrived
  }

  @Synchronized fun leave(by: Any) {
    if (owner !== by) return
    owner = null
    opened = null
    arrived = null
  }

  fun open() = synchronized(this) { opened }?.invoke()
  fun arrive() = synchronized(this) { arrived }?.invoke()

  companion object { val current = Listener() }
}
