package expo.modules.drivesense

// Input, output and state shapes of the extraction port — `src/extract/types.ts`, field for field.

/** One IMU sample after normalisation (device frame), `t` in epoch ms (may be fractional). */
data class ImuSample(val t: Double, val ua: Vec3, val g: Vec3, val w: Vec3)

/** One raw sample in the reference sign convention: `a` includes gravity, in g (face-up ≈ [0, 0, −1]). */
data class RawImuSample(val t: Double, val a: Vec3, val w: Vec3)

/** The gravity filter's carry-over between batches (`mags`: |a| of the last ≤ GRAVITY_GATE_SAMPLES − 1 samples, oldest first; `ref`: what this phone's accelerometer reads at rest, the slow mean of |a|). */
data class GravityState(val g: Vec3?, val t: Double?, val mags: List<Double>, val ref: Double)

/**
 * One GNSS fix as delivered (unknowns as negative numbers), `t` in epoch ms. `mock` (v3, plan §6):
 * the fix came from a mock location provider — it rides on the `row` payload beside the
 * FeatureRow keys and never enters the extractor.
 */
data class FixSample(
  val t: Double,
  val lat: Double,
  val lng: Double,
  val hAcc: Double,
  val speed: Double,
  val speedAcc: Double,
  val course: Double,
  val alt: Double,
  val mock: Boolean = false
)

data class PhoneSample(val locked: Boolean, val screenOn: Boolean, val appForeground: Boolean)

/**
 * `setDriveDisplay`'s argument (plan §6): what the drive notification shows, the Live Activity's
 * content field for field (`LiveDriveAttributes.ContentState`, validated as `liveDriveStateSchema`
 * validates it in JS: a value that does not fit is left out, never guessed at). The speed, its
 * tint, the speeding flag, the points and the stopped flag JS may send are not read: nothing on the
 * notification shows them.
 */
data class DriveDisplay(
  /** Posted limit in [unit]; null shows "-". */
  val limit: Double?,
  /** "mph" draws the US SPEED LIMIT plate, "km/h" the round red-ringed sign. */
  val unit: String,
  /** The drive is over (JS's last call before `stopCapture`): nothing more is posted for it. */
  val ended: Boolean = false,
  /**
   * How far over the limit the driver is, the colour of the limit's number: 0 at or under it (or
   * unknown), 1 over it, 2 past the speeding line, 3 well past it.
   */
  val limitLevel: Int = 0,
  /** When the drive started (epoch ms): the drive time counts from it; null shows no drive time. */
  val startedAt: Long? = null,
  /** The "Not driving?" hint shows. */
  val notDrivingAvailable: Boolean = false,
  /** The driving screen's dangerous-weather alert: its kind (a DangerKind id) and its title; both or neither. */
  val weatherKind: String? = null,
  val weatherText: String? = null,
  /** The app's sky ("#RRGGBB"): the driving screen's deepened sky top to bottom, and the sky accent. */
  val skyTop: String? = null,
  val skyMid: String? = null,
  val skyLow: String? = null,
  val accent: String? = null
) {
  /**
   * What shows once no update has come for [DriveNotificationText.STALE_AFTER_MS] (the app is gone),
   * as the widget's `displayState` does past its stale date: level 0, no hint, no weather; the
   * limit, the unit, the sky and the drive's start stay (the drive time keeps counting).
   */
  fun stale(): DriveDisplay = copy(
    limitLevel = 0,
    notDrivingAvailable = false,
    weatherKind = null,
    weatherText = null
  )

  companion object {
    /** Before JS has sent anything: "Speed limit -", no drive time, navy. */
    val EMPTY = DriveDisplay(limit = null, unit = "mph")

    private fun num(v: Any?): Double? = (v as? Number)?.toDouble()?.takeIf { it.isFinite() }

    private val HEX = Regex("^#[0-9A-Fa-f]{6}$")

    /** A DangerKind id, as `liveDriveStateSchema` takes it. */
    private val KIND = Regex("^[a-z][a-z_]{0,31}$")

    /** The weather title's longest (`liveDriveStateSchema`: 1 to 60 characters). */
    private const val WEATHER_TEXT_MAX = 60

    /** The highest speeding level. */
    private const val LEVEL_MAX = 3

    private fun hex(v: Any?): String? = (v as? String)?.takeIf { HEX.matches(it) }

    private fun kind(v: Any?): String? = (v as? String)?.takeIf { KIND.matches(it) }

    private fun title(v: Any?): String? = (v as? String)?.takeIf { it.isNotEmpty() && it.length <= WEATHER_TEXT_MAX }

    /** A whole number 0 to 3; anything else is 0. */
    private fun level(v: Any?): Int = num(v)?.takeIf { it % 1.0 == 0.0 && it in 0.0..LEVEL_MAX.toDouble() }?.toInt() ?: 0

    /** An epoch ms after 1970; anything else is null. */
    private fun epoch(v: Any?): Long? = num(v)?.takeIf { it > 0 && it < Long.MAX_VALUE.toDouble() }?.toLong()

    fun from(m: Map<String, Any?>): DriveDisplay {
      // The weather line shows its symbol and its words, so it is both or nothing (the widget's WeatherLine).
      val kind = kind(m["weatherKind"])
      val text = title(m["weatherText"])
      val weather = kind != null && text != null
      return DriveDisplay(
        limit = num(m["limit"]),
        unit = if (m["unit"] == "km/h") "km/h" else "mph",
        ended = m["ended"] as? Boolean ?: false,
        limitLevel = level(m["limitLevel"]),
        startedAt = epoch(m["startedAt"]),
        notDrivingAvailable = m["notDrivingAvailable"] as? Boolean ?: false,
        weatherKind = if (weather) kind else null,
        weatherText = if (weather) text else null,
        skyTop = hex(m["skyTop"]),
        skyMid = hex(m["skyMid"]),
        skyLow = hex(m["skyLow"]),
        accent = hex(m["accent"])
      )
    }
  }
}

/**
 * M1's `FeatureRow`: its 21 keys, plus the second's mean gravity direction `gx`, `gy`, `gz` (README
 * §4), null on an IMU-absent row, which then carries none of the three, and a phone lift ([lift],
 * emitted as `lx` … `lq`) on a lift second only.
 */
data class FeatureRow(
  val ts: Long,
  val lat: Double,
  val lng: Double,
  val hAcc: Double,
  val speed: Double,
  val speedAcc: Double,
  val course: Double,
  val alt: Double,
  val gnssValid: Boolean,
  val aLonMax: Double,
  val aLonMin: Double,
  val aLatMax: Double,
  val aLatMin: Double,
  val yawRateMax: Double,
  val jerkMax: Double,
  val gravityStability: Double,
  val orientationDelta: Double,
  val handlingScore: Double,
  val locked: Boolean,
  val screenOn: Boolean,
  val appForeground: Boolean,
  /** The second's mean gravity direction (`gMean`: a unit vector toward the earth, device frame), or null with the IMU absent. */
  val gx: Double? = null,
  val gy: Double? = null,
  val gz: Double? = null,
  /** A phone lift that ended in this second ([LiftStage]), or null: `lx` … `lq` only when set. */
  val lift: Lift? = null
) {
  /**
   * The bridge payload for the `row` event: exactly the contract's keys, finite numbers, integer ts,
   * `gx`, `gy`, `gz` whenever the IMU was present, and `lx` … `lq` on a lift second.
   */
  fun toMap(): Map<String, Any> {
    val m = contractMap()
    if (gx != null && gy != null && gz != null) {
      m["gx"] = gx
      m["gy"] = gy
      m["gz"] = gz
    }
    if (lift != null) {
      m["lx"] = lift.d.x
      m["ly"] = lift.d.y
      m["lz"] = lift.d.z
      m["lu"] = lift.up
      m["ld"] = lift.durS
      m["lv"] = lift.peak
      m["lq"] = lift.straight
    }
    return m
  }

  private fun contractMap(): LinkedHashMap<String, Any> = linkedMapOf(
    "ts" to ts,
    "lat" to lat,
    "lng" to lng,
    "hAcc" to hAcc,
    "speed" to speed,
    "speedAcc" to speedAcc,
    "course" to course,
    "alt" to alt,
    "gnssValid" to gnssValid,
    "aLonMax" to aLonMax,
    "aLonMin" to aLonMin,
    "aLatMax" to aLatMax,
    "aLatMin" to aLatMin,
    "yawRateMax" to yawRateMax,
    "jerkMax" to jerkMax,
    "gravityStability" to gravityStability,
    "orientationDelta" to orientationDelta,
    "handlingScore" to handlingScore,
    "locked" to locked,
    "screenOn" to screenOn,
    "appForeground" to appForeground
  )

  /** Every number finite (README §1). A row that is not is never emitted. */
  fun isFinite(): Boolean = listOfNotNull(
    lat, lng, hAcc, speed, speedAcc, course, alt, aLonMax, aLonMin, aLatMax, aLatMin,
    yawRateMax, jerkMax, gravityStability, orientationDelta, handlingScore, gx, gy, gz,
    lift?.d?.x, lift?.d?.y, lift?.d?.z, lift?.up, lift?.durS, lift?.peak, lift?.straight
  ).all { it.isFinite() }
}

data class LastFix(val lat: Double, val lng: Double, val alt: Double)

data class PrevValidFix(val t: Double, val speed: Double)

data class PrevLon(val t: Double, val v: Double)

/** Forward-axis alignment and its reset detector (`AlignmentState`). */
data class AlignmentState(
  val f: Vec3?,
  val agree: Int,
  val aligned: Boolean,
  val gravityRing: List<Vec3>,
  val gravityDevS: Int
)

data class ExtractState(
  val lastFix: LastFix?,
  val prevValidFix: PrevValidFix?,
  val lastImuT: Double?,
  val hTail: List<Vec3>,
  val prevLon: PrevLon?,
  val alignment: AlignmentState,
  /** The lift stage ([LiftStage]). */
  val lift: LiftState
)
