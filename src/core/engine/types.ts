// Contract between the native feature extractor, the detectors and the engine (product spec
// "Event detection"; modes plan §3.9; phone plan P1).
import type { DriveEvent, EventType, Tier } from '@scoring';

import type { RoadCondition, RoadGrip, RoadStamp } from '@/core/road';

/**
 * One second of fused sensing at 1 Hz: the GNSS fix, the IMU extremes over that second and the
 * phone-state signals. Accelerations are in g, speeds in m/s, angles in radians unless noted.
 *
 * The field list is the native row contract (frozen on Android), so every field stays; nothing in
 * JS reads `locked`, `appForeground` or `exempt`. The phone detector reads the gravity direction
 * (`gx`, `gy`, `gz`) and `call` on both phones, and `screenOn` on Android.
 */
export interface FeatureRow {
  /**
   * epoch ms, as an integer: the native module rounds its clock before emitting the row, since
   * the upload contract accepts only whole milliseconds.
   */
  ts: number;
  lat: number;
  lng: number;
  /** horizontal accuracy, metres */
  hAcc: number;
  /** m/s; -1 when unknown */
  speed: number;
  /** speed accuracy, m/s */
  speedAcc: number;
  /** degrees clockwise from true north */
  course: number;
  alt: number;
  gnssValid: boolean;
  /** longitudinal extremes over the second, g (positive = accelerating) */
  aLonMax: number;
  aLonMin: number;
  /** lateral extremes over the second, g */
  aLatMax: number;
  aLatMin: number;
  yawRateMax: number;
  jerkMax: number;
  /** 0..1 — how steady the gravity vector stayed over the second */
  gravityStability: number;
  /** rad — how far the phone's orientation moved over the second */
  orientationDelta: number;
  /** 0..1 — how fast the phone turned over the second (rotation off the gravity axis); not phone use */
  handlingScore: number;
  /**
   * The second's mean gravity direction (a unit vector in the device frame, pointing toward the
   * earth: face up on a table ≈ [0, 0, −1]; device frame x right, y toward the top of the screen, z
   * out of the screen), one component each, to 3 decimals. Phone pickups read the phone's tilt from
   * it (`detectors/phoneUse.ts`). Absent on a row with the IMU absent and on rows from a native build
   * that predates the keys: either is a second with no gravity reading.
   */
  gx?: number;
  gy?: number;
  gz?: number;
  /**
   * A quick, straight move of the phone that ended in this second (drive-sense `lift.ts`), all
   * seven keys or none, to 2 decimals: `lx`, `ly`, `lz` the net distance (m) in the device frame at
   * the move's start, after the car's own acceleration is projected out; `lu` its up part (m,
   * positive up); `ld` the active time (s); `lv` the peak speed (m/s); `lq` the straightness (net
   * distance over path length, 0 to 1). Phone pickups read it as the lift cue
   * (`detectors/phoneUse.ts`, `liftOf`). Absent on every other row, on a row with the IMU absent and
   * on rows from a native build that predates the keys.
   */
  lx?: number;
  ly?: number;
  lz?: number;
  lu?: number;
  ld?: number;
  lv?: number;
  lq?: number;
  /** Row contract only; read nowhere in JS. */
  locked: boolean;
  /** Android: the screen was on (`PowerManager.isInteractive`) at the end of the second; a phone pickup on Android needs it. iOS: always true (nothing is read). */
  screenOn: boolean;
  /** RoadWise is in front, as native saw it. Row contract only; read nowhere in JS. */
  appForeground: boolean;
  /**
   * The fix came from a mock provider (Android `Location.isMock()`, iOS 15+
   * `sourceInformation.isSimulatedBySoftware`). Optional: rows from a native build that predates
   * the key lack it, and absent reads as "not mock".
   */
  mock?: boolean;
  /**
   * A call during the row (bridge-only, like `mock`): `ring` or `live`; absent with none. Stored with
   * the row. A row with a call is never phone use on either phone (`detectors/phoneUse.ts`): iOS
   * cannot tell hands-free from handheld, and Android reads a call the same way.
   */
  call?: 'ring' | 'live';
  /**
   * The steps the phone's pedometer has counted since it started for this drive (bridge-only like
   * `mock`; iOS CMPedometer, Android the step counter): a whole number that only grows, and starts
   * again from 0 when the pedometer restarts (a relaunch on iOS, a reboot on Android). Absent without
   * Motion & Fitness (Android: Physical activity) or a step sensor, before the first count and in
   * older rows. The step walk end reads it (`motion.ts`).
   */
  steps?: number;
  /**
   * An exemption stamp an older build's host wrote on stored rows (`nav`, `restart`). Never written
   * now; kept optional so stored samples and traces still parse.
   */
  exempt?: 'nav' | 'restart';
  /**
   * The road state the host stamps on the row from the drive's weather reading (`RoadStamp`: the
   * grip, the sight cap), only while it lowers the warning lines. Stored with the row. It drives the
   * weather warnings only (`weatherSpeeding.ts`, the alert-only harsh detector): the events and the
   * scores never read it. Absent is a dry road in clear air.
   */
  road?: RoadStamp;
}

/** The speed limit the map layer believes applies to a row. */
export interface LimitSample {
  limitMps: number | null;
  source: 'posted' | 'statutory' | 'cached' | 'unknown';
  /** 0..1 */
  matchConfidence: number;
  parallelRoads: boolean;
}

export interface DetectorContext {
  /**
   * epoch ms before which no hard brake, start or turn starts: `NO_EVENTS_FIRST_S` after the start
   * for a drive that starts stopped, the first trusted reading over 5 mph for one started while
   * moving, the start itself for one that continues the one before (`TripSession.warmup`). Speeding
   * and phone pickups do not wait for it.
   */
  warmupEndsAt: number;
  /** The phone that recorded the drive. A row with a call is never phone use on either. */
  platform: 'ios' | 'android';
}

/** What the detector measured; shown on the summary and sent with the event. */
export interface EventMeasured {
  speedMph?: number;
  limitMph?: number;
  peakG?: number;
  /** speeding: mph past the speeding line summed over every over row (1 dp); the Speed weight reads it. */
  overMphS?: number;
  /** phone_pickup: the highest trusted GPS speed from the pickup's start through its last use row, mph (1 dp). */
  maxSpeedMph?: number;
  /** `dashcam` on (and only on) a DashPal event (`eyes_off`, `drowsy`); the phone's own detectors never set it. */
  source?: 'dashcam';
}

/** A scorable event as a detector closes it. Coordinates are added at finalize from the track. */
export interface DetectedEvent extends DriveEvent {
  measured: EventMeasured;
}

export interface Detector {
  /** Feed one row; returns the events that closed on it. */
  push(row: FeatureRow, limit: LimitSample, ctx: DetectorContext): DetectedEvent[];
  /** Close whatever is still open at trip end. */
  flush(): DetectedEvent[];
}

/** An episode in progress, for the HUD's glow and the alert layer. */
export interface OpenEpisode {
  id: string;
  type: EventType;
  /** The tier so far (speeding: the current row's). */
  tier: Tier;
  startedAt: number;
}

/** The three hard-movement kinds. */
export type HarshKind = 'hard_brake' | 'hard_accel' | 'hard_corner';

/** A hard brake, start or turn the harsh detector has just confirmed: alert it now (its tier so far). */
export interface HarshAlert {
  id: string;
  type: HarshKind;
  tier: Tier;
  /**
   * A weather warning (the alert-only harsh detector: confirmed at the grip's lines, under the dry
   * one): the road's grip. Never an event. Absent on a regular alert.
   */
  road?: RoadGrip;
}

/**
 * A phone pickup alert the phone detector raised on the latest row: the pickup confirmed (the first
 * alert, its tier so far), or `repeat` as its time in hand reached the next mark.
 */
export interface PhoneAlert {
  /** The pickup's id (its event's, once it closes). */
  id: string;
  tier: Tier;
  repeat: boolean;
}

/** The speeding episode in progress (its end window included), as the engine's alerts read it. */
export interface SpeedingEpisode {
  id: string;
  /** epoch ms of its first over row. */
  startedAt: number;
  /** Over rows so far (`durationS` if it closed now). */
  overRows: number;
  /** mph past the line summed over every over row, unrounded. */
  overMphS: number;
  /** The current row is over the line. */
  over: boolean;
}

/** What the speeding detector read on its latest row, when it could use the row. */
export interface SpeedingReading {
  /** The row's speed over the posted limit it is judged on (1 = at the limit). */
  ratio: number;
  /** mph past the speeding line (`speedingLine`, A = L + T(L)): over the line when above 0. */
  overMph: number;
}

/**
 * The weather "Slow down" stretch in progress (`weatherSpeeding.ts`): rows over the speeding line of
 * the limit the road state lowered, its end window included. Alert-only, never an event.
 */
export interface WeatherSpeedingStretch {
  /** `wx-speeding-<first over row ts>`: unique in a drive, never an event id. */
  id: string;
  /** epoch ms of its first over row. */
  startedAt: number;
  /** The condition that lowered the limit on its latest over row. */
  road: RoadCondition;
  /** The current row is over the weather line. */
  over: boolean;
  /** mph past the weather line on the current row; 0 when not over. */
  overMph: number;
}

/** Every detector behind one `push`/`flush`, plus what the engine reads per row. */
export interface DetectorSuite extends Detector {
  /** The speeding episode in progress on the latest row, if any. */
  openSpeeding(): OpenEpisode | null;
  /**
   * The speeding detector's reading of the latest row: null when it could not use it (no posted
   * limit it acts on, an unknown or untrusted speed, a poor fix).
   */
  speedingNow(): SpeedingReading | null;
  /** The speeding episode in progress, its end window included (whatever the current row), or null. */
  speedingEpisode(): SpeedingEpisode | null;
  /** The hard brakes, starts and turns first confirmed on the latest row (each told once). */
  harshAlerts(): HarshAlert[];
  /**
   * The weather hard brake, start and turn warnings first confirmed on the latest row (each told
   * once; `road` set, tier minor): alert-only, never events.
   */
  weatherHarshAlerts(): HarshAlert[];
  /** The weather "Slow down" stretch on the latest row (its end window included), or null. */
  weatherSpeeding(): WeatherSpeedingStretch | null;
  /** The phone pickup alerts the latest row raised (at most one; each told once). */
  phoneAlerts(): PhoneAlert[];
  /** A speeding episode is active on the latest row: its distance is not safe miles. */
  unsafe(): boolean;
}
