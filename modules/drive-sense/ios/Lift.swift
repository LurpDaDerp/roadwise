// Phone lifts: a quick, straight move of the phone, told by how far it moved (README §7 step 10).
//
// Port of `src/extract/lift.ts`, line for line: the same order of operations, doubles throughout,
// the reference's constants by name. `FeatureExtractor.extractSecond` runs every sample through
// `LiftStage.second` after the frame update, so the capture path and `selfTest` both run it and the
// golden vectors check it. Pure: Foundation only, no sensors, no clock.
import Foundation

private typealias K = ExtractConstants

enum LiftStage {
  /// Samples the ring keeps: ceil(LIFT_RING_S × IMU_RATE_HZ) = 63.
  static let ringN = Int((K.LIFT_RING_S * K.IMU_RATE_HZ).rounded(.up))

  private static func mean(_ vs: [Vec3], _ from: Int, _ to: Int) -> Vec3 {
    var sum = Vec3.zero
    for j in from..<to { sum = vAdd(sum, vs[j]) }
    return vScale(sum, 1 / Double(to - from))
  }

  private static func reseed(_ st: inout LiftState, _ ua: Vec3) {
    st.base = ua
    st.devTail = []
    st.quietN = 0
    st.loudT = nil
    st.run = nil
  }

  /// Integrates a closed run and applies the guards; nil when it is no plausible move.
  private static func evaluate(_ st: LiftState, _ run: LiftRun, _ ctx: LiftContext) -> Lift? {
    let iPre = run.startSeq - (st.count - st.ring.count) - K.LIFT_BRACKET_N
    if iPre < 0 { return nil }
    let w = Array(st.ring[iPre...])
    let m = w.count
    let s0 = K.LIFT_BRACKET_N
    let p0 = m - K.LIFT_BRACKET_N
    let durS = (w[p0].t - w[s0].t) / 1000
    if durS < K.LIFT_MIN_S || durS > K.LIFT_MAX_S { return nil }
    if run.impact > K.LIFT_IMPACT_G { return nil }

    var gSum = Vec3.zero
    for j in 0..<s0 { gSum = vAdd(gSum, w[j].g) }
    let g0 = vNormalize(gSum)
    var rot = Mat3.identity
    var k: [Vec3] = []
    k.reserveCapacity(m)
    for j in 0..<m {
      if j > 0 { rot = rot.times(Mat3.exp(vScale(w[j].w, w[j].dt))) }
      k.append(vScale(vSub(rot.times(w[j].a), g0), -K.G_MPS2))
    }

    let pre = mean(k, 0, s0)
    let post = mean(k, p0, m)
    let tS = w[s0].t
    let tE = w[p0].t
    var kc: [Vec3] = []
    kc.reserveCapacity(m)
    for j in 0..<m {
      if j < s0 {
        kc.append(vSub(k[j], pre))
      } else if j >= p0 {
        kc.append(vSub(k[j], post))
      } else {
        kc.append(vSub(k[j], vAdd(pre, vScale(vSub(post, pre), (w[j].t - tS) / (tE - tS)))))
      }
    }

    var v: [Vec3] = [Vec3.zero]
    var peakRaw = 0.0
    for j in 1..<m {
      let vj = vAdd(v[j - 1], vScale(vAdd(kc[j - 1], kc[j]), w[j].dt / 2))
      v.append(vj)
      peakRaw = max(peakRaw, vNorm(vj))
    }

    let vEnd = mean(v, p0, m)
    let vLimit = max(K.LIFT_VEND_MPS, K.LIFT_VEND_RATIO * peakRaw)
    if vNorm(vEnd) > vLimit { return nil }

    let tA = w[s0 - 1].t
    var vz: [Vec3] = []
    vz.reserveCapacity(m)
    for j in 0..<m {
      vz.append(j < s0 || j >= p0 ? Vec3.zero : vSub(v[j], vScale(vEnd, (w[j].t - tA) / (tE - tA))))
    }

    var d = Vec3.zero
    var path = 0.0
    var peak = 0.0
    for j in 1..<m {
      let h = w[j].dt / 2
      d = vAdd(d, vScale(vAdd(vz[j - 1], vz[j]), h))
      path += (vNorm(vz[j - 1]) + vNorm(vz[j])) * h
      peak = max(peak, vNorm(vz[j]))
    }
    let dist = vNorm(d)
    if dist < K.LIFT_MIN_M || dist > K.LIFT_MAX_M { return nil }
    if peak < K.LIFT_MIN_PEAK_MPS { return nil }
    let straight = dist / path
    if straight < K.LIFT_MIN_STRAIGHT { return nil }

    // The car's part: a horizontal step between the brackets, then the inertia rule.
    let dc = vScale(vReject(vSub(post, pre), g0), 1 / K.G_MPS2)
    if vNorm(dc) >= K.LIFT_COMMON_G {
      let u = vNormalize(dc)
      d = vSub(d, vScale(u, vDot(d, u)))
    }

    let f = ctx.f.map { vNormalize(vReject($0, g0)) } ?? Vec3.zero
    let aligned = !vIsZero(f)
    let l = aligned ? vNormalize(vCross(f, g0)) : Vec3.zero
    var lonHard = false
    var latHard = false
    if let dvG = ctx.dvG, abs(dvG) >= K.LIFT_CAR_G { lonHard = true }
    if ctx.speed >= 0 {
      var wSum = Vec3.zero
      for j in 0..<s0 { wSum = vAdd(wSum, w[j].w) }
      let centripetal = (ctx.speed * abs(vDot(vScale(wSum, 1 / Double(s0)), g0))) / K.G_MPS2
      if centripetal >= K.LIFT_CAR_G { latHard = true }
    }
    if aligned {
      let lon = max(abs(vDot(pre, f)), abs(vDot(post, f))) / K.G_MPS2
      let lat = max(abs(vDot(pre, l)), abs(vDot(post, l))) / K.G_MPS2
      if lon >= K.LIFT_CAR_G { lonHard = true }
      if lat >= K.LIFT_CAR_G { latHard = true }
    }
    if lonHard || latHard {
      let vert = vScale(g0, vDot(d, g0))
      var horiz = aligned ? vSub(d, vert) : Vec3.zero
      var axes: [Vec3] = []
      if aligned && lonHard { axes.append(f) }
      if aligned && latHard { axes.append(l) }
      for axis in axes {
        let a = vAngle(horiz, axis)
        let off = (min(a, Double.pi - a) * 180) / Double.pi
        if off <= K.LIFT_INERTIA_DEG { horiz = Vec3.zero }
      }
      d = vAdd(vert, horiz)
    }

    if vNorm(d) < K.LIFT_MIN_M { return nil }
    return Lift(d: d, up: -vDot(d, g0), durS: durS, peak: peak, straight: straight)
  }

  /// One sample through the stage; a move when one closed on it.
  private static func step(_ st: inout LiftState, _ s: ImuSample, _ ctx: LiftContext) -> Lift? {
    let last = st.lastT
    var gap = true
    if let l = last { gap = s.t <= l || (s.t - l) / 1000 > K.IMU_MAX_DT_S }
    if gap { st = LiftState.initial() }
    let dt = gap ? 0 : (s.t - (last ?? s.t)) / 1000
    st.lastT = s.t

    let base = st.base ?? s.ua
    st.base = base
    let dv = vSub(s.ua, base)
    var tail = st.devTail
    tail.append(dv)
    var sm = Vec3.zero
    for x in tail { sm = vAdd(sm, x) }
    let dev = vNorm(vScale(sm, 1 / Double(tail.count)))
    st.devTail = Array(tail.suffix(K.LIFT_SMOOTH_N - 1))
    let raw = vNorm(dv)
    st.ring.append(LiftSample(t: s.t, dt: dt, a: vAdd(s.g, s.ua), g: s.g, w: s.w, dev: dev))
    if st.ring.count > ringN { st.ring.removeFirst() }
    st.count += 1

    guard let run = st.run else {
      let thr = max(K.LIFT_ACTIVE_G, K.LIFT_NOISE_K * st.sigma)
      if dev > thr {
        if st.quietN >= K.LIFT_BRACKET_N {
          let endThr = K.LIFT_END_RATIO * thr
          var back = 0
          let n = st.ring.count
          while back < st.quietN - K.LIFT_BRACKET_N && back < n - 1 {
            if st.ring[n - 2 - back].dev < endThr { break }
            back += 1
          }
          st.run = LiftRun(startSeq: st.count - 1 - back, startT: st.ring[n - 1 - back].t, thr: thr, quiet: 0, impact: raw)
          st.loudT = nil
          return nil
        }
        st.quietN = 0
        let loudT = st.loudT ?? s.t
        st.loudT = loudT
        if (s.t - loudT) / 1000 > K.LIFT_MAX_S { reseed(&st, s.ua) }
        return nil
      }
      st.quietN += 1
      st.loudT = nil
      st.base = vAdd(base, vScale(vSub(s.ua, base), dt / (K.LIFT_BASE_TAU_S + dt)))
      st.sigma += (dev - st.sigma) * (dt / (K.LIFT_SIGMA_TAU_S + dt))
      return nil
    }

    var next = run
    next.impact = max(run.impact, raw)
    let endThr = K.LIFT_END_RATIO * run.thr
    next.quiet = dev < endThr ? run.quiet + 1 : 0
    if next.quiet >= K.LIFT_BRACKET_N {
      st.run = nil
      st.quietN = K.LIFT_BRACKET_N
      return evaluate(st, next, ctx)
    }
    st.run = next
    let tooLong = next.quiet == 0 && (s.t - next.startT) / 1000 > K.LIFT_MAX_S
    if tooLong || next.startSeq - K.LIFT_BRACKET_N < st.count - st.ring.count { reseed(&st, s.ua) }
    return nil
  }

  /// The second's samples through the stage: the move with the largest distance that closed in it.
  static func second(_ imu: [ImuSample], ctx: LiftContext, state: LiftState) -> (lift: Lift?, state: LiftState) {
    var st = state
    var best: Lift?
    for s in imu {
      if let found = step(&st, s, ctx), best.map({ vNorm(found.d) > vNorm($0.d) }) ?? true { best = found }
    }
    return (best, st)
  }
}
