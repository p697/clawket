package com.clawket.push

import org.junit.Assert.assertEquals
import org.junit.Test

class ListenerTest {
  @Test fun aModuleThatIsDestroyedLateDoesNotSilenceTheNextOne() {
    val heard = mutableListOf<String>()
    val listener = Listener()
    val old = Any()
    val next = Any()
    listener.listen(old, { heard.add("old") }, {})
    listener.listen(next, { heard.add("opened") }, { heard.add("arrived") })
    listener.leave(old)
    listener.open()
    listener.arrive()
    assertEquals(listOf("opened", "arrived"), heard)
    listener.leave(next)
    listener.open()
    listener.arrive()
    assertEquals(2, heard.size)
  }
}
