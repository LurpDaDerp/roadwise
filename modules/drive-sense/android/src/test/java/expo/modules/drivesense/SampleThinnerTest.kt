package expo.modules.drivesense

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every delivery rate reaches the extractor at 25 to 31 Hz. Pure JVM. */
class SampleThinnerTest {
  private fun keptIn10s(hz: Double, jitterMs: Double = 0.0): Int {
    val t = SampleThinner()
    return (0 until (hz * 10).toInt()).count { t.keep(5_000.0 + it * 1000.0 / hz + if (it % 2 == 0) jitterMs else -jitterMs) }
  }

  @Test
  fun `25, 26 and 30 Hz pass untouched, and 25 Hz with jitter does too`() {
    assertEquals(250, keptIn10s(25.0))
    assertEquals(260, keptIn10s(26.0))
    assertEquals(300, keptIn10s(30.0))
    assertEquals(250, keptIn10s(25.0, jitterMs = 3.5))
  }

  @Test
  fun `faster rates are thinned to 25 to 31 Hz`() {
    assertEquals(250, keptIn10s(50.0))
    for (hz in listOf(52.0, 60.0, 100.0, 104.0, 200.0, 208.0, 416.0)) {
      val n = keptIn10s(hz)
      assertTrue("$hz Hz kept $n", n in 250..313)
    }
  }

  @Test
  fun `a stamp before the last kept one, or a reset, starts again`() {
    val t = SampleThinner()
    assertTrue(t.keep(1_000.0))
    assertTrue(t.keep(10.0))
    t.reset()
    assertTrue(t.keep(11.0))
  }
}
