// Every tunable number of the feature-extraction reference (R1, rev1: I20).
//
// The Swift (`ios/FeatureExtractor.swift`, `ios/Alignment.swift`) and Kotlin
// (`android/.../FeatureExtractor.kt`, `Alignment.kt`, `GravityFilter.kt`) ports declare these
// under the SAME names with the SAME values. The README's algorithm section refers to them by
// name; changing one here means changing it in both ports and regenerating the golden vectors
// (`npm run vectors:make` equivalent: `node modules/drive-sense/scripts/make-vectors.ts`).
//
// Pure module: no imports, safe under Node strip-types, Deno and Hermes.

/** Standard gravity, m/s² per g. */
export const G_MPS2 = 9.80665;

/** Nominal IMU rate the ports request (40 000 µs on Android, 1/25 s on iOS). */
export const IMU_RATE_HZ = 25;

/** Fewer IMU samples than this in a second → the IMU-absent encoding (R2). */
export const MIN_IMU_SAMPLES = 10;

/** Trailing moving-average length, in samples, applied to horizontal user acceleration. */
export const SMOOTH_SAMPLES = 5;

/** A sample interval longer than this (seconds) is clamped to it for integration and jerk. */
export const IMU_MAX_DT_S = 0.1;

// ——— GNSS ———

/** A fix is valid only with a horizontal accuracy at or under this (metres). */
export const GNSS_MAX_HACC_M = 50;
/** A fix is valid only if it is at most this old (seconds) at the row's timestamp. */
export const GNSS_MAX_AGE_S = 1.5;
/** `hAcc` written when the second has no fix, or the fix's accuracy is unknown (negative). */
export const NO_FIX_HACC_M = 9999;
/** Written for an unknown `speed`, `speedAcc` or `course` (R2). */
export const UNKNOWN = -1;

// ——— Forward-axis alignment (device frame, no magnetometer) ———

/** |ΔvGNSS/Δt| between consecutive valid fixes must reach this (g) for an alignment update. */
export const ALIGN_MIN_G = 0.1;
/** Weight of the new direction in the forward-axis update. */
export const ALIGN_ALPHA = 0.1;
/** Consecutive agreeing updates needed before the frame counts as aligned. */
export const ALIGN_MIN_UPDATES = 5;
/** An update agrees when its direction lies within this angle (rad) of the current forward axis. */
export const ALIGN_TOL_RAD = 0.35;
/**
 * The second's mean horizontal user acceleration must reach this (g) for its direction to be
 * used — below it the direction is noise even when GNSS says the speed changed.
 */
export const ALIGN_MIN_H_G = 0.05;

// ——— Alignment reset (the phone moved relative to the car) ———

/** `orientationDelta` above this in one second resets the alignment. */
export const RESET_ORIENT_RAD = 0.35;
/** The second's gravity direction differing from the recent mean by more than this (rad)… */
export const RESET_GRAVITY_RAD = 0.2;
/** …for this many consecutive seconds resets the alignment. */
export const RESET_GRAVITY_S = 2;
/** Number of past seconds whose mean gravity direction forms the reference for the reset. */
export const GRAVITY_MEAN_S = 10;

// ——— Frame-free phone-state features ———

/** `gravityStability` = 1 − clamp(maxAngle / this, 0, 1). */
export const GRAVITY_STABILITY_RAD = 0.2;
/** Off-gravity-axis angular-rate RMS (rad/s) below which handling reads as zero. */
export const HANDLING_W_FLOOR = 0.15;
/** Span (rad/s) over which the handling score rises from 0 to 1 above the floor. */
export const HANDLING_W_SPAN = 0.6;
/** A second at or above this `gravityStability` counts as steady… */
export const HANDLING_STABLE_GS = 0.95;
/** …and its handling score is multiplied by this. */
export const HANDLING_STABLE_FACTOR = 0.5;

// ——— Android gravity filter (complementary: gyro propagation + accelerometer low-pass) ———

/**
 * Time constant (s) of the accelerometer correction in the gravity filter. Gyro-dominant on
 * purpose: at 0.5 s a 0.45 g brake was absorbed into "gravity" within a second (N1 fix round).
 */
export const GRAVITY_TAU_S = 5;
/**
 * The accelerometer corrects gravity only while its magnitude is within this (g) of what this phone
 * reads at rest (`GRAVITY_REF_TAU_S`; 1 g on a perfect one), so
 * dynamic acceleration (a hard brake, a corner) never tilts the estimate; the gyro alone carries it.
 * A horizontal acceleration h moves |a| by √(1 + h²) − 1 ≈ h²/2, so this gate trips at
 * h = √((1 + GATE)² − 1) ≈ 0.2 g — it must stay below HARSH_ACCEL_G (0.28; a test enforces it).
 */
export const GRAVITY_GATE_G = 0.02;
/**
 * The gate reads the MEAN |a| over this many samples (the current one and the previous ones;
 * 200 ms at 25 Hz), not each sample: per-sample noise (σ ≈ 0.01 g) would otherwise open the gate
 * on a fraction of the samples of a held 0.25 g acceleration and leak it into gravity
 * (N1 fix round 4). The mean restarts when the filter re-seeds.
 */
export const GRAVITY_GATE_SAMPLES = 5;
/**
 * What the phone's accelerometer reads at rest: a running mean of |a| with this time constant (s),
 * from 1 g at the start of a capture and kept across re-seeds. Many phones read a few hundredths of
 * a g off 1; against a fixed 1 g the gate would stay shut on them (gravity left to the gyro's
 * drift) or open in the middle of a brake. Far longer than any brake, so a brake never moves it.
 */
export const GRAVITY_REF_TAU_S = 60;
/** The running mean stays within this (g) of 1 g: no working accelerometer is further off. */
export const GRAVITY_REF_SPAN_G = 0.06;
/** A gap between raw samples longer than this (s), or a non-increasing timestamp, re-seeds gravity from the accelerometer. */
export const GRAVITY_RESET_GAP_S = 1;

// ——— Phone lifts (`lift.ts`): loose pre-filters; the tight lines live in JS, tunable over the air ———

/** Seconds of samples the lift stage keeps (the ring holds ceil(LIFT_RING_S × IMU_RATE_HZ) = 63). */
export const LIFT_RING_S = 2.5;
/** Samples in the trailing mean of the deviation vector. */
export const LIFT_SMOOTH_N = 3;
/** Time constant (s) of the user-acceleration baseline, updated on quiet samples only (the high-pass). */
export const LIFT_BASE_TAU_S = 0.5;
/** Time constant (s) of the quiet-noise level σ. */
export const LIFT_SIGMA_TAU_S = 10;
/** Floor of the active threshold, g. */
export const LIFT_ACTIVE_G = 0.03;
/** The active threshold is max(LIFT_ACTIVE_G, LIFT_NOISE_K × σ). */
export const LIFT_NOISE_K = 3;
/** Hysteresis: a run's quiet samples sit under this × its threshold. */
export const LIFT_END_RATIO = 0.5;
/** Quiet samples in a row before a run and after it (the zero-velocity brackets; 240 ms at 25 Hz). */
export const LIFT_BRACKET_N = 6;
/** A move's active time must lie within these (s). */
export const LIFT_MIN_S = 0.2;
export const LIFT_MAX_S = 1.6;
/** A move's net distance must lie within these (m). */
export const LIFT_MIN_M = 0.06;
export const LIFT_MAX_M = 1;
/** A move's peak speed must reach this (m/s). */
export const LIFT_MIN_PEAK_MPS = 0.1;
/** A move's straightness (net distance over path length) must reach this. */
export const LIFT_MIN_STRAIGHT = 0.4;
/** A raw deviation above this (g) inside a run is an impact (a pothole strike, a drop): no move. */
export const LIFT_IMPACT_G = 1.5;
/** The speed left at the end (m/s) may be at most max(LIFT_VEND_MPS, LIFT_VEND_RATIO × peak speed). */
export const LIFT_VEND_MPS = 0.15;
export const LIFT_VEND_RATIO = 0.35;
/** A horizontal change this large (g) between the brackets removes the move along it (the car's own step). */
export const LIFT_COMMON_G = 0.08;
/** The car accelerating this hard (g: GNSS, the car frame or speed × yaw rate) turns on the inertia rule. */
export const LIFT_CAR_G = 0.15;
/** The inertia rule drops a horizontal move within this angle (degrees) of the car's axis. */
export const LIFT_INERTIA_DEG = 45;

// ——— Numerics and the self-test ———

/** Vectors shorter than this are treated as zero by `normalize`. */
export const EPS = 1e-9;
/** Largest absolute per-field difference the self-test accepts between a native port and this reference. */
export const SELF_TEST_TOLERANCE = 1e-6;
