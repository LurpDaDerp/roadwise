// The value types of the lift stage (`Lift.swift`): port of the `LiftSample`, `LiftRun` and
// `LiftState` shapes of `src/extract/types.ts` and of `lift.ts`'s `Lift`, `LiftContext` and 3 × 3
// rotation helpers.
import Foundation

/// One sample in the lift stage's ring.
struct LiftSample {
  var t: Double
  /// seconds since the sample before (0 for the first after a reset)
  var dt: Double
  /// the accelerometer reading g + ua, g, device frame
  var a: Vec3
  var g: Vec3
  var w: Vec3
  /// the smoothed deviation from the baseline, g
  var dev: Double
}

/// A run of active samples under way.
struct LiftRun {
  var startSeq: Int
  var startT: Double
  var thr: Double
  var quiet: Int
  var impact: Double
}

struct LiftState {
  var lastT: Double?
  var count: Int
  var ring: [LiftSample]
  var base: Vec3?
  var sigma: Double
  var devTail: [Vec3]
  var quietN: Int
  var loudT: Double?
  var run: LiftRun?

  static func initial() -> LiftState {
    LiftState(lastT: nil, count: 0, ring: [], base: nil, sigma: 0, devTail: [], quietN: 0, loudT: nil, run: nil)
  }
}

/// One move, as the row carries it (lx … lq).
struct Lift {
  var d: Vec3
  var up: Double
  var durS: Double
  var peak: Double
  var straight: Double
}

/// What the second knows about the car, for the inertia rule.
struct LiftContext {
  /// this second's signed ΔvGNSS/Δt in g
  var dvG: Double?
  /// the GNSS speed (m/s) when the fix is valid and the speed known, else −1
  var speed: Double
  /// the learned forward axis when the frame was aligned before this second
  var f: Vec3?
}

/// A 3 × 3 rotation, as three rows.
struct Mat3 {
  var r0: Vec3
  var r1: Vec3
  var r2: Vec3

  static let identity = Mat3(r0: Vec3(x: 1, y: 0, z: 0), r1: Vec3(x: 0, y: 1, z: 0), r2: Vec3(x: 0, y: 0, z: 1))

  func times(_ v: Vec3) -> Vec3 { Vec3(x: vDot(r0, v), y: vDot(r1, v), z: vDot(r2, v)) }

  func times(_ b: Mat3) -> Mat3 {
    let c0 = Vec3(x: b.r0.x, y: b.r1.x, z: b.r2.x)
    let c1 = Vec3(x: b.r0.y, y: b.r1.y, z: b.r2.y)
    let c2 = Vec3(x: b.r0.z, y: b.r1.z, z: b.r2.z)
    return Mat3(
      r0: Vec3(x: vDot(r0, c0), y: vDot(r0, c1), z: vDot(r0, c2)),
      r1: Vec3(x: vDot(r1, c0), y: vDot(r1, c1), z: vDot(r1, c2)),
      r2: Vec3(x: vDot(r2, c0), y: vDot(r2, c1), z: vDot(r2, c2))
    )
  }

  /// The rotation by `phi` (axis × angle, rad), Rodrigues; the identity when |phi| is exactly 0.
  static func exp(_ phi: Vec3) -> Mat3 {
    let th = vNorm(phi)
    if th == 0 { return identity }
    let x = phi.x / th
    let y = phi.y / th
    let z = phi.z / th
    let s = sin(th)
    let c = 1 - cos(th)
    return Mat3(
      r0: Vec3(x: 1 + c * (x * x - 1), y: -s * z + c * x * y, z: s * y + c * x * z),
      r1: Vec3(x: s * z + c * x * y, y: 1 + c * (y * y - 1), z: -s * x + c * y * z),
      r2: Vec3(x: -s * y + c * x * z, y: s * x + c * y * z, z: 1 + c * (z * z - 1))
    )
  }
}
