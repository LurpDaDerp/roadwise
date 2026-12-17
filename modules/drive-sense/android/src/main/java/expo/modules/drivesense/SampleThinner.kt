package expo.modules.drivesense

/**
 * Thins one sensor's samples to the 25 Hz the extractor is built for (README §7): a sample under
 * [MIN_GAP_MS] after the last one kept is dropped. 25, 26 and 30 Hz pass untouched, jitter included;
 * 50 and 100 Hz become 25, 52 and 104 Hz 26, 200 Hz about 29. Pure; stamps are the sensor's own.
 */
class SampleThinner {
  companion object {
    const val MIN_GAP_MS = 32.0
  }

  private var lastKeptMs: Double? = null

  fun reset() {
    lastKeptMs = null
  }

  /** Whether the sample stamped [clockMs] is kept. One stamped before the last kept (a restarted clock) is. */
  fun keep(clockMs: Double): Boolean {
    val last = lastKeptMs
    if (last != null && clockMs >= last && clockMs - last < MIN_GAP_MS) return false
    lastKeptMs = clockMs
    return true
  }
}
