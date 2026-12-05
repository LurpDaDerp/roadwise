package expo.modules.drivesense

import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/** One sample in the lift stage's ring (`dev`: the smoothed deviation from the baseline, g). */
data class LiftSample(val t: Double, val dt: Double, val a: Vec3, val g: Vec3, val w: Vec3, val dev: Double)

/** A run of active samples under way. */
data class LiftRun(val startSeq: Int, val startT: Double, val thr: Double, val quiet: Int, val impact: Double)

/** The lift stage's carry-over between seconds (`LiftState` of `src/extract/types.ts`). */
data class LiftState(
  val lastT: Double?,
  val count: Int,
  val ring: List<LiftSample>,
  val base: Vec3?,
  val sigma: Double,
  val devTail: List<Vec3>,
  val quietN: Int,
  val loudT: Double?,
  val run: LiftRun?
)

/** One move, as the row carries it (`lx` … `lq`). */
data class Lift(val d: Vec3, val up: Double, val durS: Double, val peak: Double, val straight: Double)

/** What the second knows about the car, for the inertia rule (`speed` −1 when unknown). */
data class LiftContext(val dvG: Double?, val speed: Double, val f: Vec3?)

/**
 * Phone lifts: a quick, straight move of the phone, told by how far it moved (README §7 step 10) —
 * a line-for-line port of `src/extract/lift.ts`. Same order of operations, doubles throughout,
 * constants by the reference's names. [FeatureExtractor.extractSecond] runs every sample through
 * [second] after the frame update, so the capture path and [SelfTest] both run it and the golden
 * vectors check it. Pure: no sensors, no clock.
 */
object LiftStage {
  /** Samples the ring keeps: ceil(LIFT_RING_S × IMU_RATE_HZ) = 63. */
  val RING_N: Int = ceil(LIFT_RING_S * IMU_RATE_HZ).toInt()

  private val ZERO = Vec3(0.0, 0.0, 0.0)

  fun initialState(): LiftState = LiftState(
    lastT = null, count = 0, ring = emptyList(), base = null, sigma = 0.0,
    devTail = emptyList(), quietN = 0, loudT = null, run = null
  )

  /** A 3 × 3 rotation as three rows. */
  private class Mat3(val r0: Vec3, val r1: Vec3, val r2: Vec3) {
    fun times(v: Vec3): Vec3 = Vec3(dot(r0, v), dot(r1, v), dot(r2, v))

    fun times(b: Mat3): Mat3 {
      val c0 = Vec3(b.r0.x, b.r1.x, b.r2.x)
      val c1 = Vec3(b.r0.y, b.r1.y, b.r2.y)
      val c2 = Vec3(b.r0.z, b.r1.z, b.r2.z)
      return Mat3(
        Vec3(dot(r0, c0), dot(r0, c1), dot(r0, c2)),
        Vec3(dot(r1, c0), dot(r1, c1), dot(r1, c2)),
        Vec3(dot(r2, c0), dot(r2, c1), dot(r2, c2))
      )
    }
  }

  private val IDENTITY = Mat3(Vec3(1.0, 0.0, 0.0), Vec3(0.0, 1.0, 0.0), Vec3(0.0, 0.0, 1.0))

  /** The rotation by [phi] (axis × angle, rad), Rodrigues; the identity when |phi| is exactly 0. */
  private fun expRot(phi: Vec3): Mat3 {
    val th = norm(phi)
    if (th == 0.0) return IDENTITY
    val x = phi.x / th
    val y = phi.y / th
    val z = phi.z / th
    val s = sin(th)
    val c = 1 - cos(th)
    return Mat3(
      Vec3(1 + c * (x * x - 1), -s * z + c * x * y, s * y + c * x * z),
      Vec3(s * z + c * x * y, 1 + c * (y * y - 1), -s * x + c * y * z),
      Vec3(-s * y + c * x * z, s * x + c * y * z, 1 + c * (z * z - 1))
    )
  }

  private fun mean(vs: List<Vec3>, from: Int, to: Int): Vec3 {
    var sum = ZERO
    for (j in from until to) sum = add(sum, vs[j])
    return scale(sum, 1.0 / (to - from))
  }

  /** The working copy one second mutates. */
  private class Work(s: LiftState) {
    var lastT = s.lastT
    var count = s.count
    val ring = ArrayDeque(s.ring)
    var base = s.base
    var sigma = s.sigma
    var devTail: List<Vec3> = s.devTail
    var quietN = s.quietN
    var loudT = s.loudT
    var run = s.run

    fun reset() {
      lastT = null; count = 0; ring.clear(); base = null; sigma = 0.0
      devTail = emptyList(); quietN = 0; loudT = null; run = null
    }

    /** A fresh start that keeps the ring and σ: the baseline jumps to [ua], a new pre-bracket is needed. */
    fun reseed(ua: Vec3) {
      base = ua; devTail = emptyList(); quietN = 0; loudT = null; run = null
    }

    fun freeze(): LiftState = LiftState(lastT, count, ring.toList(), base, sigma, devTail, quietN, loudT, run)
  }

  /** Integrates a closed run and applies the guards; null when it is no plausible move. */
  private fun evaluate(st: Work, run: LiftRun, ctx: LiftContext): Lift? {
    val iPre = run.startSeq - (st.count - st.ring.size) - LIFT_BRACKET_N
    if (iPre < 0) return null
    val w = st.ring.subList(iPre, st.ring.size).toList()
    val m = w.size
    val s0 = LIFT_BRACKET_N
    val p0 = m - LIFT_BRACKET_N
    val durS = (w[p0].t - w[s0].t) / 1000
    if (durS < LIFT_MIN_S || durS > LIFT_MAX_S) return null
    if (run.impact > LIFT_IMPACT_G) return null

    var gSum = ZERO
    for (j in 0 until s0) gSum = add(gSum, w[j].g)
    val g0 = normalize(gSum)
    var rot = IDENTITY
    val k = ArrayList<Vec3>(m)
    for (j in 0 until m) {
      if (j > 0) rot = rot.times(expRot(scale(w[j].w, w[j].dt)))
      k.add(scale(sub(rot.times(w[j].a), g0), -G_MPS2))
    }

    val pre = mean(k, 0, s0)
    val post = mean(k, p0, m)
    val tS = w[s0].t
    val tE = w[p0].t
    val kc = ArrayList<Vec3>(m)
    for (j in 0 until m) {
      kc.add(
        when {
          j < s0 -> sub(k[j], pre)
          j >= p0 -> sub(k[j], post)
          else -> sub(k[j], add(pre, scale(sub(post, pre), (w[j].t - tS) / (tE - tS))))
        }
      )
    }

    val v = ArrayList<Vec3>(m)
    v.add(ZERO)
    var peakRaw = 0.0
    for (j in 1 until m) {
      val vj = add(v[j - 1], scale(add(kc[j - 1], kc[j]), w[j].dt / 2))
      v.add(vj)
      peakRaw = max(peakRaw, norm(vj))
    }

    val vEnd = mean(v, p0, m)
    val vLimit = max(LIFT_VEND_MPS, LIFT_VEND_RATIO * peakRaw)
    if (norm(vEnd) > vLimit) return null

    val tA = w[s0 - 1].t
    val vz = ArrayList<Vec3>(m)
    for (j in 0 until m) {
      vz.add(if (j < s0 || j >= p0) ZERO else sub(v[j], scale(vEnd, (w[j].t - tA) / (tE - tA))))
    }

    var d = ZERO
    var path = 0.0
    var peak = 0.0
    for (j in 1 until m) {
      val h = w[j].dt / 2
      d = add(d, scale(add(vz[j - 1], vz[j]), h))
      path += (norm(vz[j - 1]) + norm(vz[j])) * h
      peak = max(peak, norm(vz[j]))
    }
    val dist = norm(d)
    if (dist < LIFT_MIN_M || dist > LIFT_MAX_M) return null
    if (peak < LIFT_MIN_PEAK_MPS) return null
    val straight = dist / path
    if (straight < LIFT_MIN_STRAIGHT) return null

    // The car's part: a horizontal step between the brackets, then the inertia rule.
    val dc = scale(reject(sub(post, pre), g0), 1.0 / G_MPS2)
    if (norm(dc) >= LIFT_COMMON_G) {
      val u = normalize(dc)
      d = sub(d, scale(u, dot(d, u)))
    }

    val f = ctx.f?.let { normalize(reject(it, g0)) } ?: ZERO
    val aligned = !isZero(f)
    val l = if (aligned) normalize(cross(f, g0)) else ZERO
    var lonHard = false
    var latHard = false
    val dvG = ctx.dvG
    if (dvG != null && abs(dvG) >= LIFT_CAR_G) lonHard = true
    if (ctx.speed >= 0) {
      var wSum = ZERO
      for (j in 0 until s0) wSum = add(wSum, w[j].w)
      val centripetal = (ctx.speed * abs(dot(scale(wSum, 1.0 / s0), g0))) / G_MPS2
      if (centripetal >= LIFT_CAR_G) latHard = true
    }
    if (aligned) {
      val lon = max(abs(dot(pre, f)), abs(dot(post, f))) / G_MPS2
      val lat = max(abs(dot(pre, l)), abs(dot(post, l))) / G_MPS2
      if (lon >= LIFT_CAR_G) lonHard = true
      if (lat >= LIFT_CAR_G) latHard = true
    }
    if (lonHard || latHard) {
      val vert = scale(g0, dot(d, g0))
      var horiz = if (aligned) sub(d, vert) else ZERO
      val axes = ArrayList<Vec3>(2)
      if (aligned && lonHard) axes.add(f)
      if (aligned && latHard) axes.add(l)
      for (axis in axes) {
        val a = angle(horiz, axis)
        val off = (min(a, Math.PI - a) * 180) / Math.PI
        if (off <= LIFT_INERTIA_DEG) horiz = ZERO
      }
      d = add(vert, horiz)
    }

    if (norm(d) < LIFT_MIN_M) return null
    return Lift(d, -dot(d, g0), durS, peak, straight)
  }

  /** One sample through the stage; a move when one closed on it. */
  private fun step(st: Work, s: ImuSample, ctx: LiftContext): Lift? {
    val last = st.lastT
    val gap = last == null || s.t <= last || (s.t - last) / 1000 > IMU_MAX_DT_S
    if (gap) st.reset()
    val dt = if (last == null || gap) 0.0 else (s.t - last) / 1000
    st.lastT = s.t

    val base = st.base ?: s.ua
    st.base = base
    val dv = sub(s.ua, base)
    val tail = st.devTail + dv
    var sm = ZERO
    for (x in tail) sm = add(sm, x)
    val dev = norm(scale(sm, 1.0 / tail.size))
    st.devTail = tail.takeLast(LIFT_SMOOTH_N - 1)
    val raw = norm(dv)
    st.ring.addLast(LiftSample(s.t, dt, add(s.g, s.ua), s.g, s.w, dev))
    if (st.ring.size > RING_N) st.ring.removeFirst()
    st.count += 1

    val run = st.run
    if (run == null) {
      val thr = max(LIFT_ACTIVE_G, LIFT_NOISE_K * st.sigma)
      if (dev > thr) {
        if (st.quietN >= LIFT_BRACKET_N) {
          val endThr = LIFT_END_RATIO * thr
          var back = 0
          val n = st.ring.size
          while (back < st.quietN - LIFT_BRACKET_N && back < n - 1) {
            if (st.ring[n - 2 - back].dev < endThr) break
            back += 1
          }
          st.run = LiftRun(st.count - 1 - back, st.ring[n - 1 - back].t, thr, 0, raw)
          st.loudT = null
          return null
        }
        st.quietN = 0
        val loudT = st.loudT ?: s.t
        st.loudT = loudT
        if ((s.t - loudT) / 1000 > LIFT_MAX_S) st.reseed(s.ua)
        return null
      }
      st.quietN += 1
      st.loudT = null
      st.base = add(base, scale(sub(s.ua, base), dt / (LIFT_BASE_TAU_S + dt)))
      st.sigma += (dev - st.sigma) * (dt / (LIFT_SIGMA_TAU_S + dt))
      return null
    }

    val endThr = LIFT_END_RATIO * run.thr
    val next = run.copy(impact = max(run.impact, raw), quiet = if (dev < endThr) run.quiet + 1 else 0)
    if (next.quiet >= LIFT_BRACKET_N) {
      st.run = null
      st.quietN = LIFT_BRACKET_N
      return evaluate(st, next, ctx)
    }
    st.run = next
    val tooLong = next.quiet == 0 && (s.t - next.startT) / 1000 > LIFT_MAX_S
    if (tooLong || next.startSeq - LIFT_BRACKET_N < st.count - st.ring.size) st.reseed(s.ua)
    return null
  }

  /**
   * The second's samples through the stage: the move with the largest distance that closed in this
   * second (its post-bracket completed here), or null, and the carried state.
   */
  fun second(imu: List<ImuSample>, ctx: LiftContext, state: LiftState): Pair<Lift?, LiftState> {
    val st = Work(state)
    var best: Lift? = null
    for (s in imu) {
      val found = step(st, s, ctx) ?: continue
      val b = best
      if (b == null || norm(found.d) > norm(b.d)) best = found
    }
    return Pair(best, st.freeze())
  }
}
