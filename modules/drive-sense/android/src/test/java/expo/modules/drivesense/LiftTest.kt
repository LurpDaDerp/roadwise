package expo.modules.drivesense

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.abs
import kotlin.math.sqrt

/**
 * The golden vectors (`assets/vectors/<name>.json`, which Jest holds to a fresh generation of the
 * TypeScript reference) through [SelfTest.run], the on-device entry point, on the JVM: the
 * production [FeatureExtractor], [LiftStage], [GravityFilter] and conversion must answer every row
 * as the reference does (numbers within SELF_TEST_TOLERANCE, the same keys, so a lift key on a
 * second without a lift fails as surely as a missing one).
 */
class LiftTest {
  /** Gradle runs unit tests from the module directory (`modules/drive-sense/android`). */
  private val dir = File("../assets/vectors")

  private fun vectors(): List<JSONObject> {
    assertTrue("the golden vectors are at ${dir.absolutePath}", dir.isDirectory)
    return dir.listFiles { f -> f.name.endsWith(".json") }!!.sortedBy { it.name }.map { JSONObject(it.readText(Charsets.UTF_8)) }
  }

  private val liftKeys = listOf("lx", "ly", "lz", "lu", "ld", "lv", "lq")

  private fun compare(expected: Any?, actual: Any?, path: String, out: MutableList<String>) {
    when (expected) {
      is Number -> {
        val a = (actual as? Number)?.toDouble()
        if (a == null || !a.isFinite() || abs(a - expected.toDouble()) > SELF_TEST_TOLERANCE) out.add("$path: expected $expected, got $actual")
      }
      is JSONArray -> {
        val a = actual as? JSONArray
        if (a == null || a.length() != expected.length()) { out.add("$path: expected $expected, got $actual"); return }
        for (i in 0 until expected.length()) compare(expected.get(i), a.get(i), "$path[$i]", out)
      }
      is JSONObject -> {
        val a = actual as? JSONObject
        if (a == null) { out.add("$path: expected an object, got $actual"); return }
        for (k in expected.keys()) compare(expected.get(k), if (a.has(k)) a.get(k) else null, "$path.$k", out)
        for (k in a.keys()) if (!expected.has(k)) out.add("$path.$k: not expected, got ${a.get(k)}")
      }
      else -> if (expected != actual) out.add("$path: expected $expected, got $actual")
    }
  }

  @Test
  fun `every golden vector through the production self-test matches the reference`() {
    val all = vectors()
    assertTrue("the lift vectors are there", all.map { it.getString("name") }.containsAll(listOf("mount-lift-no-tilt", "brake-mounted-lift-negative", "pothole-mounted")))
    val wire = JSONArray()
    for (v in all) wire.put(JSONObject().put("name", v.getString("name")).put("kind", v.getString("kind")).put("inputs", v.getJSONObject("inputs")))
    val results = JSONObject(SelfTest.run(wire.toString())).getJSONArray("results")
    assertEquals(all.size, results.length())
    val failures = ArrayList<String>()
    all.forEachIndexed { i, v ->
      val name = v.getString("name")
      val r = results.getJSONObject(i)
      if (r.has("error")) { failures.add("$name: ${r.get("error")}"); return@forEachIndexed }
      val expected = v.getJSONObject("expected")
      val key = if (expected.has("rows")) "rows" else "batches"
      compare(expected.get(key), r.opt(key), "$name.$key", failures)
    }
    assertTrue(failures.take(20).joinToString("\n"), failures.isEmpty())
  }

  @Test
  fun `the mount lift row alone carries all seven lift keys, measured as a 20 cm reach`() {
    val v = vectors().first { it.getString("name") == "mount-lift-no-tilt" }
    val wire = JSONArray().put(JSONObject().put("name", "m").put("kind", "extract").put("inputs", v.getJSONObject("inputs")))
    val rows = JSONObject(SelfTest.run(wire.toString())).getJSONArray("results").getJSONObject(0).getJSONArray("rows")
    val lifted = (0 until rows.length()).filter { rows.getJSONObject(it).has("lx") }
    assertEquals(listOf(7), lifted)
    val r = rows.getJSONObject(7)
    for (k in liftKeys) assertTrue("row 7 has $k", r.has(k))
    val d = sqrt(r.getDouble("lx") * r.getDouble("lx") + r.getDouble("ly") * r.getDouble("ly") + r.getDouble("lz") * r.getDouble("lz"))
    assertEquals(0.2, d, 0.03)
    assertTrue("up", r.getDouble("lu") > 0.12)
  }

  @Test
  fun `the stage resets on a gap, keeps 63 samples and never emits on a still phone`() {
    assertEquals(63, LiftStage.RING_N)
    val g = Vec3(0.1, -0.94, -0.34)
    fun second(from: Double) = (0 until 25).map { ImuSample(from + it * 40.0, Vec3(0.0, 0.0, 0.0), g, Vec3(0.0, 0.0, 0.0)) }
    val ctx = LiftContext(dvG = null, speed = -1.0, f = null)
    val (l1, s1) = LiftStage.second(second(1_700_000_000_000.0), ctx, LiftStage.initialState())
    assertNull(l1)
    assertEquals(25, s1.ring.size)
    val (l2, s2) = LiftStage.second(second(1_700_000_001_500.0), ctx, s1)
    assertNull(l2)
    assertEquals(25, s2.count)
    var st = s2
    for (i in 0 until 3) st = LiftStage.second(second(1_700_000_002_500.0 + i * 1000), ctx, st).second
    assertEquals(63, st.ring.size)
  }

  @Test
  fun `a row without a lift sends no lift keys, and a lift row sends all seven`() {
    val base = FeatureRow(
      ts = 1L, lat = 0.0, lng = 0.0, hAcc = 5.0, speed = 10.0, speedAcc = 0.5, course = 0.0, alt = 0.0,
      gnssValid = true, aLonMax = 0.0, aLonMin = 0.0, aLatMax = 0.0, aLatMin = 0.0, yawRateMax = 0.0,
      jerkMax = 0.0, gravityStability = 1.0, orientationDelta = 0.0, handlingScore = 0.0,
      locked = false, screenOn = true, appForeground = true, gx = 0.0, gy = -1.0, gz = 0.0
    )
    assertTrue(liftKeys.none { base.toMap().containsKey(it) })
    val lifted = base.copy(lift = Lift(Vec3(0.0, 0.2, 0.0), 0.2, 0.8, 0.47, 0.99)).toMap()
    assertTrue(liftKeys.all { lifted.containsKey(it) })
    assertEquals(0.2, lifted["lu"] as Double, 0.0)
    assertTrue(base.copy(lift = Lift(Vec3(Double.NaN, 0.0, 0.0), 0.0, 0.8, 0.47, 0.99)).isFinite().not())
  }
}
