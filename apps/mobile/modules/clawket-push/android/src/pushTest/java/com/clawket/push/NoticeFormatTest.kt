package com.clawket.push

import java.io.File
import java.util.Base64
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class NoticeFormatTest {
  @Test fun opensSharedFixturesAndRoundTripsActions() {
    val rows = JSONArray(File(requireNotNull(System.getProperty("clawket.noticeVectors"))).readText())
    assertTrue(rows.length() > 0)
    for (i in 0 until rows.length()) {
      val row = rows.getJSONObject(i)
      val key = row.getString("key").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
      val kid = row.getString("kid")
      val sealed = Base64.getUrlDecoder().decode(row.getString("sealed"))
      val data = NotifySeal.open(key, kid, row.getString("use"), sealed)
      assertEquals(row.getString("json"), String(data, Charsets.UTF_8).trimEnd(' '))
      val box = NotifySeal.action(key, kid, data)
      val again = NotifySeal.open(key, kid, "up", box)
      assertTrue(data.contentEquals(again))
    }
  }
}
