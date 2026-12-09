package expo.modules.drivesense

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * The drive notification's words and its parsing (ruling 6: the Live Activity's content, rules and
 * VoiceOver words). Pure JVM.
 */
class DriveNotificationTextTest {
  private fun display(
    limit: Double? = 35.0,
    unit: String = "mph",
    level: Int = 0,
    startedAt: Long? = null,
    hint: Boolean = false,
    kind: String? = null,
    text: String? = null
  ) = DriveDisplay(
    limit = limit,
    unit = unit,
    limitLevel = level,
    startedAt = startedAt,
    notDrivingAvailable = hint,
    weatherKind = kind,
    weatherText = text
  )

  @Test
  fun `the title is the limit, "-" when unknown, the colour covers the number only`() {
    assertEquals("Speed limit 35", DriveNotificationText.title(display()))
    assertEquals("Speed limit 36", DriveNotificationText.title(display(limit = 35.5)))
    assertEquals("Speed limit -", DriveNotificationText.title(display(limit = null)))
    assertEquals("Speed limit 100", DriveNotificationText.title(display(limit = 100.0, unit = "km/h")))
    assertEquals(12 until 14, DriveNotificationText.limitRange(display()))
    assertEquals(12 until 13, DriveNotificationText.limitRange(display(limit = null)))
    assertEquals("35", DriveNotificationText.title(display()).substring(DriveNotificationText.limitRange(display())))
  }

  @Test
  fun `the number's colour by speeding level, on the white sign and on a dark ground`() {
    assertEquals(listOf("#000000", "#B88300", "#E8590C", "#D7263D"), (0..3).map { DriveNotificationText.signNumberColor(it) })
    assertEquals(listOf(null, "#FFC300", "#FF9A45", "#FF4D4D"), (0..3).map { DriveNotificationText.darkNumberColor(it) })
    // colorized in the sky: the dark ground's colours; promoted: the sign's; level 0 never spans
    assertNull(DriveNotificationText.titleNumberColor(0, false))
    assertNull(DriveNotificationText.titleNumberColor(0, true))
    assertEquals("#FF9A45", DriveNotificationText.titleNumberColor(2, false))
    assertEquals("#E8590C", DriveNotificationText.titleNumberColor(2, true))
    assertNull(DriveNotificationText.titleNumberColor(4, true))
  }

  @Test
  fun `the text - the weather line and "Not driving?" while they show, none without them`() {
    assertNull(DriveNotificationText.text(display()))
    assertNull(DriveNotificationText.bigText(display()))
    assertEquals("Not driving?", DriveNotificationText.text(display(hint = true)))
    assertNull(DriveNotificationText.bigText(display(hint = true)))
    val full = display(hint = true, kind = "heavy_rain", text = "Heavy rain")
    assertEquals("🌧️ Heavy rain · Not driving?", DriveNotificationText.text(full))
    assertEquals("🌧️ Heavy rain\nNot driving?", DriveNotificationText.bigText(full))
  }

  @Test
  fun `every danger kind has its symbol, an unknown kind gets the warning sign`() {
    val kinds = listOf(
      "blizzard", "freezing_rain", "black_ice", "freezing_drizzle", "hail", "high_wind", "heavy_snow", "snow_on_road",
      "freezing_fog", "dense_fog", "low_visibility", "thunderstorm", "heavy_rain", "standing_water", "strong_wind", "rain_at_night"
    )
    for (k in kinds) assertNotEquals(k, WeatherSymbol.WARNING, WeatherSymbol.of(k))
    assertEquals(WeatherSymbol.WARNING, WeatherSymbol.of("volcano"))
    assertEquals("⛈️", WeatherSymbol.of("thunderstorm"))
  }

  @Test
  fun `the chip is the limit's number alone`() {
    assertEquals("35", DriveNotificationText.chip(display()))
    assertEquals("120", DriveNotificationText.chip(display(limit = 120.0, unit = "km/h")))
    assertEquals("-", DriveNotificationText.chip(display(limit = null)))
  }

  @Test
  fun `TalkBack reads VoiceOver's words`() {
    assertEquals("Speed limit 35", DriveNotificationText.accessibility(display()))
    assertEquals(
      "Speed limit 50, over the limit. Heavy rain. Not driving?",
      DriveNotificationText.accessibility(display(limit = 50.0, unit = "km/h", level = 2, hint = true, kind = "heavy_rain", text = "Heavy rain"))
    )
    assertEquals("Speed limit unknown", DriveNotificationText.accessibility(display(limit = null)))
  }

  @Test
  fun `stale - level 0, no hint or weather, the limit, unit, sky and drive start stay`() {
    val live = display(level = 3, startedAt = 1_700_000_000_000L, hint = true, kind = "hail", text = "Hail").copy(skyMid = "#102030", accent = "#FFC300")
    val s = live.stale()
    assertEquals(0, s.limitLevel)
    assertFalse(s.notDrivingAvailable)
    assertNull(s.weatherKind)
    assertNull(s.weatherText)
    assertEquals(35.0, s.limit!!, 0.0)
    assertEquals("mph", s.unit)
    assertEquals("#102030", s.skyMid)
    assertEquals(1_700_000_000_000L, s.startedAt)
    assertEquals("Speed limit 35", DriveNotificationText.title(s))
    assertNull(DriveNotificationText.text(s))
    assertEquals(120_000L, DriveNotificationText.STALE_AFTER_MS)
  }

  @Test
  fun `the content key changes with what shows and only with it`() {
    val a = display()
    assertEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(skyTop = "#000000"), false))
    assertEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(limit = 35.2), false))
    assertEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(DriveDisplay.from(mapOf("limit" to 35, "speed" to 50, "speedTint" to "#FF0000", "speeding" to true)), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a, true))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(limitLevel = 1), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(startedAt = 1_700_000_000_000L), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(notDrivingAvailable = true), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(weatherKind = "hail", weatherText = "Hail"), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(limit = 40.0), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(unit = "km/h"), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(skyMid = "#000000"), false))
    assertNotEquals(DriveNotificationText.key(a, false), DriveNotificationText.key(a.copy(accent = "#000000"), false))
    assertNotEquals(DriveNotificationText.key(a.copy(limitLevel = 2), false), DriveNotificationText.key(a.copy(limitLevel = 2).stale(), false))
  }

  @Test
  fun `parsing keeps only what the Live Activity's schema takes`() {
    val d = DriveDisplay.from(
      mapOf(
        "speed" to 34, "limit" to Double.NaN, "unit" to "km/h", "points" to 1240, "stopped" to true,
        "speedTint" to "#ff0000", "speeding" to true, "notDrivingAvailable" to true, "limitLevel" to 2.0,
        "startedAt" to 1_700_000_000_123.0, "weatherKind" to "heavy_rain", "weatherText" to "Heavy rain",
        "skyMid" to "navy", "accent" to "#FFC300"
      )
    )
    assertNull(d.limit)
    assertEquals("km/h", d.unit)
    assertEquals(2, d.limitLevel)
    assertEquals(1_700_000_000_123L, d.startedAt)
    assertTrue(d.notDrivingAvailable)
    assertEquals("heavy_rain", d.weatherKind)
    assertEquals("Heavy rain", d.weatherText)
    assertNull(d.skyMid)
    assertEquals("#FFC300", d.accent)
    assertFalse(d.ended)
    // A level is a whole number 0 to 3; anything else is 0.
    for (bad in listOf<Any?>(4, -1, 1.5, "2", Double.NaN, true, null)) {
      assertEquals(bad.toString(), 0, DriveDisplay.from(mapOf("limitLevel" to bad)).limitLevel)
    }
    assertEquals(3, DriveDisplay.from(mapOf("limitLevel" to 3)).limitLevel)
    // A drive's start is a finite epoch after 1970.
    for (bad in listOf<Any?>(0, -5, Double.POSITIVE_INFINITY, "1700000000000", null)) {
      assertNull(bad.toString(), DriveDisplay.from(mapOf("startedAt" to bad)).startedAt)
    }
    assertEquals(1_700_000_000_000L, DriveDisplay.from(mapOf("startedAt" to 1_700_000_000_000L)).startedAt)
    // A weather line is its symbol and its words: half of one is none.
    val half = DriveDisplay.from(mapOf("unit" to "mph", "weatherKind" to "Heavy Rain!", "weatherText" to "Heavy rain"))
    assertNull(half.weatherKind)
    assertNull(half.weatherText)
    val long = DriveDisplay.from(mapOf("unit" to "mph", "weatherKind" to "hail", "weatherText" to "x".repeat(61)))
    assertNull(long.weatherKind)
    assertNull(DriveDisplay.from(mapOf("unit" to "mph", "weatherKind" to "hail", "weatherText" to "")).weatherText)
    assertEquals("mph", DriveDisplay.from(mapOf("unit" to "knots")).unit)
    assertTrue(DriveDisplay.from(mapOf("unit" to "mph", "ended" to true)).ended)
  }

  @Test
  fun `Live Updates start at API 36_1 as SDK_INT_FULL writes it`() {
    assertEquals(3_600_001, LiveUpdates.SDK_INT_FULL_36_1)
  }
}
