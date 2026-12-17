// The drive engine's contract (product spec "Starting and ending a drive"; modes plan §3.4, §3.9).
//
// Everything the engine knows about the outside world comes in through `EngineDeps` and
// `EngineEvent`; everything it decides goes out through the `EngineDeps` callbacks and
// `EngineSnapshot`. Time is only ever the `ts` on an event or a row.
import type { MotionActivity } from '@drive-sense';
import type { EventType, Tier } from '@scoring';

import type { RoadCondition } from '@/core/road';

import type { SpeedFix } from './displaySpeed';
import type { ExposureState } from './exposure';
import type { LimitBuckets } from './limitBuckets';
import type { SpeedTraceState } from './speedTrace';
import type { DetectedEvent, DetectorContext, DetectorSuite, FeatureRow, LimitSample } from './types';

/** idle → recording → finalizing → idle. Nothing starts a drive but `start` (or `adopt`). */
export type EngineStatus = 'idle' | 'recording' | 'finalizing';

/** Why the drive closed. Local only; never uploaded. `limit`: it reached `MAX_DRIVE_MS`. A "Not driving?" cancel is not an end. */
export type EndCause = 'manual' | 'stopped' | 'walking' | 'orphan' | 'limit';

/** How a drive began: noticed by the phone on its own (iOS), or from the Start card's waiting session. */
export type DriveOrigin = 'auto' | 'manual';

/**
 * Where the drive's start time came from: traced back to the last stop before the rise (`trace`),
 * the motion coprocessor's automotive run (`motion`, iOS), or the first row seen (`wake`).
 */
export type StartSource = 'trace' | 'motion' | 'wake';

export interface Fix {
  lat: number;
  lng: number;
  /** epoch ms */
  ts: number;
}

/** A saved place's kind, as the engine knows it (the places feature's `PlaceKind`). */
export type PlaceKindOf = 'home' | 'work' | 'school' | 'custom';

/**
 * The saved place a drive ended at: the place-arrival end (`motion.ts`) at a place where the car
 * last moved surely at it (`motion.ts` `welcomeAt`), for the "Welcome home" line.
 */
export interface EndPlace {
  id: string;
  kind: PlaceKindOf;
  /** Home, Work, School, or the driver's own name for it. */
  name: string;
}

/** A saved place as the engine reads it (`EngineDeps.places`): who it is and where. */
export interface PlaceSpot extends EndPlace {
  lat: number;
  lng: number;
  /** Where the driver usually parks there (`core/places/match.ts` `placeAnchor`); null or absent: none yet. */
  anchor?: { lat: number; lng: number } | null;
}

/** One valid fix of the drive, kept for the polyline and the events' coordinates. */
export interface TrackPoint extends Fix {
  hAcc: number;
}

/**
 * When the drive's events start counting (spec "Rules against false positives"). Replaced, never
 * mutated (`noteWarmup`).
 */
export interface Warmup {
  /** The drive started within `MERGE_GAP_S` of the end of the phone's previous drive: no warm-up. */
  continues: boolean;
  /** The first trusted speed reading has been seen, or the 30 s are over: `endsAt` is final. */
  decided: boolean;
  /** epoch ms; rows before it start no event. */
  endsAt: number;
}

/**
 * The session as it stood right after the drive's latest movement row (`session.ts` "Movement"):
 * what a drive closed at its last movement keeps. Computed from the rows alone, so the live engine
 * and the replay agree on it (bar `safeDistanceM`, which follows the detectors).
 */
export interface MovementMark {
  /** `ts` of the movement row; the drive's last movement ends one row later. */
  rowTs: number;
  rowsCount: number;
  validGnssRows: number;
  mockRows: number;
  movingRows: number;
  imuActiveRows: number;
  distanceM: number;
  safeDistanceM: number;
  nightDistanceM: number;
  maxSpeedMps: number;
  lastFix: Fix | null;
  /** `track.length` right after the row. */
  trackLength: number;
  /** The opportunity counters right after the row (`exposure.ts`): a cut drive counts none of its tail. */
  exposure: Readonly<ExposureState>;
  /** The limit time by kind of road right after the row (`limitBuckets.ts`), the same way. */
  limitBuckets: LimitBuckets;
  /** The speed trace right after the row (`speedTrace.ts`): a cut drive's holds only rows up to the cut. */
  speedTrace: Readonly<SpeedTraceState>;
}

/** The movement rule's running state (`session.ts`). Replaced on every row, never mutated. */
export interface MotionTrack {
  /** Consecutive pace rows (trusted speed over 5 mph) ending at the latest row. */
  paceRun: number;
  /** Any of them had a fix worse than `MAX_H_ACC_M`. */
  paceRunPoor: boolean;
  /** `ts` of the latest pace row. */
  lastPaceTs: number | null;
  /** Where place movement is measured from. */
  anchor: { lat: number; lng: number; hAcc: number } | null;
  /** No anchor is set before this `ts` (a position jump settling). */
  anchorAfter: number | null;
  /** The previous valid fix was already past the place threshold. */
  placePending: boolean;
  /** Rows with a known speed since the anchor was set, and how many of them were at walking pace. */
  speedRows: number;
  walkRows: number;
  /** Of those, the rows from a carried phone (`session.carried`): a crawl needs few. */
  carriedRows: number;
  /** The pedometer's count when the anchor was set (`FeatureRow.steps`), or null without one. */
  anchorSteps: number | null;
  /** End of the latest row that held the clock since the last movement (fix-less, or a crawl). */
  heldUntil: number | null;
  /** The previous row was a driving row (`session.drivingRow`). */
  prevDrive: boolean;
}

/**
 * One drive as the engine accumulates it. Mutable while open; the finalizer receives a frozen
 * copy once.
 */
export interface TripSession {
  clientTripId: string;
  /** epoch ms the drive started: its traced-back start (the waiting session's or native's), or the first row. */
  startedAt: number;
  /** How the drive began. */
  origin: DriveOrigin;
  /** Where `startedAt` came from; null for a drive rebuilt from a trip row that does not say. */
  startSource: StartSource | null;
  /** The place the drive started when it is not its first row (the parked spot native fell back to), else null. */
  startPlace: { lat: number; lng: number } | null;
  /** epoch ms where driving stopped; null while open. */
  endedAt: number | null;
  endCause: EndCause | null;
  lastRowTs: number | null;
  rowsCount: number;
  validGnssRows: number;
  /** Rows whose fix came from a mock provider. */
  mockRows: number;
  /** Rows with a known speed at or above 5 mph, and how many of them showed any IMU activity. */
  movingRows: number;
  /**
   * `ts` of the drive's first row with a known speed at or above 5 mph (`MOVING_MIN_MPH`): when the
   * car first moved. Null until then; never changes after. A Start-card drive's too-short test
   * counts from it (`finalize.ts` `manualTooShort`).
   */
  firstMovingAt: number | null;
  imuActiveRows: number;
  /** Haversine over consecutive valid fixes, metres (GNSS jumps skipped). */
  distanceM: number;
  /** Distance outside active speeding episodes. */
  safeDistanceM: number;
  /** Distance driven after sunset / before sunrise at the car's position. */
  nightDistanceM: number;
  maxSpeedMps: number;
  firstFix: Fix | null;
  lastFix: Fix | null;
  track: TrackPoint[];
  events: DetectedEvent[];
  /** Rows the recorder has not made durable yet, oldest first. */
  pending: FeatureRow[];
  /** `ts` of the last durable row. */
  checkpointTs: number | null;
  /** The highest native journal `seq` taken in (iOS; rows without one leave it), or null. Stored at each checkpoint. */
  lastSeq: number | null;
  warmup: Readonly<Warmup>;
  /** The drive's opportunity counters so far (`exposure.ts`): slowdowns, speed-ups, turns, limit time. */
  exposure: Readonly<ExposureState>;
  /** The drive's limit time by kind of road so far (`limitBuckets.ts`). Frozen and replaced, never mutated. */
  limitBuckets: LimitBuckets;
  /** The drive's speed over time so far (`speedTrace.ts`). Frozen and replaced, never mutated. */
  speedTrace: Readonly<SpeedTraceState>;
  /** The latest movement (`session.ts`), or null while the car has not moved. */
  moved: Readonly<MovementMark> | null;
  /**
   * The movement marks of the last `MARK_KEEP_MS` before the newest, oldest first; `moved` is the
   * last. Frozen and replaced, never mutated. The walking end cuts at one of them.
   */
  marks: readonly Readonly<MovementMark>[];
  /**
   * `ts` of the row that completed the drive's first two consecutive driving rows (a known, trusted
   * GPS speed of 10 mph or more): the car reached driving speed. Null until then; never changes after.
   */
  droveAt: number | null;
  /**
   * `ts` of the latest row that completed two consecutive driving rows: the car was last at driving
   * speed. Null until `droveAt`, which it equals at first. An on-foot report is void once this is
   * at or after the moment its walk began (`machine.ts`).
   */
  lastDroveAt: number | null;
  /**
   * The last known GPS speed (any accuracy) and its row `ts`; null before the first. `carried`: that
   * row read as a carried phone (`session.carried`, never on a row with no IMU), so a reading at walking pace may be the driver's
   * own walk (`motion.carStillDriving`).
   */
  lastSpeed: Readonly<{ mps: number; ts: number; carried: boolean }> | null;
  motion: Readonly<MotionTrack>;
  /** Closed at its last movement (`closeAtLastMovement`): the tail after it is left out. */
  cut: boolean;
  /**
   * The saved place the drive ended at by the place-arrival end (`motion.ts`) when the car last moved
   * within 20 m of it or 12 m of where the driver usually parks there (`welcomeAt`), else null.
   */
  endPlace: EndPlace | null;
}

/**
 * An alert the engine raised: the alert layer plays it, the HUD glows for 1.5 s (`lastAlert`; a
 * `repeat` is sounded only). `id` is the episode's (a speeding episode's becomes its event's when it
 * closes): use it as a key only.
 */
export interface AlertEvent {
  id: string;
  type: EventType;
  tier: Tier;
  /** epoch ms, row clock */
  at: number;
  /**
   * A repeat, sounded, never shown (never `lastAlert`, so no banner and no shake): speeding's chime
   * while the car stays over the line, a phone pickup's tone and haptic while the phone stays in hand.
   */
  repeat?: true;
  /**
   * A weather warning: the condition it is for (`speeding`: the one that lowered the limit, `fog`
   * when the sight cap did; a hard brake, start or turn: the grip). It warns at the weather line,
   * sooner than the regular one, and is never an event: no points. Tier minor; it sounds, shows and
   * shakes like the regular warning of its type, the banner marking it with the condition's icon and
   * colour. Absent on a regular alert.
   */
  road?: RoadCondition;
}

/**
 * The halo shakes on it: a hard brake, start or turn and a phone pickup as they are confirmed, a
 * speeding episode on its first over row, and a weather warning as it alerts (tier minor). Two on the
 * same row are one shake (the later key wins). Never a DashPal alert, never a repeat.
 */
export interface EventShake {
  /** Unique per shake in a drive. */
  key: string;
  /** epoch ms, row clock: the row it happened on. */
  at: number;
  /** The event's tier so far: the shake's size. */
  tier: Tier;
}

export interface EngineSnapshot {
  status: EngineStatus;
  clientTripId: string | null;
  /** How the open drive began; null when not recording. */
  origin: DriveOrigin | null;
  startedAt: number | null;
  lastRowTs: number | null;
  /**
   * The speed to show at `speedAt`, m/s (`displaySpeed.ts`): the Kalman estimate from each fix's
   * Doppler speed, 0 for a car standing still or creeping under 3 mph, held through lost fixes (0
   * once the car is still), 0 before the first fix of a drive.
   * `stopped`, `lockedOut` and every detector read the raw row speed.
   */
  speedMps: number;
  /**
   * The acceleration (m/s²) the screen carries `speedMps` on with from `speedAt`
   * (`displaySpeed.carriedSpeed`); 0 when cruising, shown as 0 or before any fix.
   */
  speedAccelMps2: number;
  /** The time `speedMps` stands for (the last measured fix's, host clock), or null before any. */
  speedAt: number | null;
  /** The newest row's known GPS speed (m/s), null when it had none: the halo's speeding hold. */
  rowSpeedMps: number | null;
  /** There is a speed to show: always during a drive (the screen never shows "—" for it); false with no drive. */
  speedKnown: boolean;
  limit: LimitSample;
  /**
   * The limit the sign shows, whole mph: a posted limit or, on a road with none, its class default
   * (`limit.source` says `statutory`; shown, never scored); a row with none (unknown, low-confidence
   * or hAcc > 30 m, `SIGN_MAX_H_ACC_M`) keeps the last one for up to 10 s (`displayLimit.ts`), then
   * null → "-". Display only: the detectors judge each row against its own `limit` (`limitMphFor`,
   * which also refuses a fix worse than 20 m).
   */
  limitMph: number | null;
  /**
   * The sign's limit (`limitMph`) as the newest row's road state judges it (`judgedLimitMph`: a wet,
   * snowy or icy road or low visibility tightens it; not rounded): exactly `limitMph` on an unstamped
   * row, null with it. Display only: the tint starts at it.
   */
  judgedLimitMph: number | null;
  /** The speeding tier of the current row's episode, for the driving screen's halo. */
  speedingTier: Tier | null;
  /**
   * The speed the screen shows (`speedMps`) over the sign's limit as the road state judges it
   * (`judgedLimitMph`; `limitMph` itself on an unstamped row), 1 at that limit (`machine.tintRatio`);
   * null while the sign shows "-" and when not recording. Display only: the colour follows the
   * numbers the driver reads from the first row, with no warm-up and no gate past the sign's own (a
   * class default, a sign-only match and a held limit tint like a posted one), so it starts to move
   * the moment the speed passes the sign, or the tightened limit on a slippery road or in fog. The
   * driving screen's halo tints from it, and the lock screen's limit colour steps by it; speeding itself is
   * judged by the detector.
   */
  speedingRatio: number | null;
  /**
   * The weather "Slow down" the band holds: the condition (`RoadCondition`) while the current row is
   * over the speeding line of the limit the road state lowered (`judgedLimitMph`) and not over the
   * speeding line itself; null whenever the speeding "Slow down" holds (`speedingTier` set), off the
   * weather line, and when not recording. A warning only: never an event, no points.
   */
  speedingWeather: RoadCondition | null;
  /**
   * The current row is over the speeding line (`speedingLine`, A = L + T(L)), or the weather
   * "Slow down" holds (`speedingWeather`): the halo pulses, and a speeding alert's sound is still
   * wanted. False when not recording.
   */
  speedingOver: boolean;
  /**
   * The last GPS course, degrees clockwise from true north, from a valid fix with a known course
   * while moving at 5 mph or more (`COURSE_MIN_MPS`); held while slower or without a course; null
   * before the drive's first and when not recording. The driving screen's compass.
   */
  courseDeg: number | null;
  /**
   * The compass's bearing, degrees clockwise from true north, [0, 360): worked out from where the
   * car went (the newest fix against one at least 15 m back within 15 s, accuracy-gated), the GPS
   * course standing in or winning through a turn (`displayBearing.ts`), so the phone's own
   * orientation never moves it. Held while stopped or crawling under 3 mph and through lost fixes;
   * null before the drive's first and when not recording (the screen then shows the phone's heading).
   */
  bearingDeg: number | null;
  /** Where `bearingDeg` came from: `'track'` (the car's movement) whenever there is one; null with none. */
  bearingSource: 'track' | null;
  /**
   * The latest event the halo shakes on (`EventShake`), or null before the first of the drive and
   * when not recording. The driving screen shakes on each new `key`.
   */
  lastShake: EventShake | null;
  /** Known speed at or below 5 mph (`MOVING_MIN_MPH`). */
  stopped: boolean;
  /**
   * epoch ms the drive ends by itself unless the car moves (`session.autoEndAt`; only the 12 h cap
   * while the host holds the ends, `EngineDeps.holdEnds`); null unless recording.
   */
  autoEndAt: number | null;
  /**
   * epoch ms the place-arrival end (`motion.ts`) ends the drive unless the walk or the stop is
   * called off: the car stopped at a saved place it had left and the driver 5 s into a reported
   * walk. Null with no car at a place or no standing walk, while the host holds the ends, before
   * driving speed, and unless recording.
   */
  arriveAt: number | null;
  /** The drive has reached driving speed (`session.droveAt`: two trusted readings of 10 mph or more in a row); false when not recording. */
  drove: boolean;
  distanceM: number;
  /** Recording at a last known speed (`session.lastSpeed`) above 5 mph: the UI shows only the End control. */
  lockedOut: boolean;
  lastAlert: AlertEvent | null;
}

/** A row's fix as the speed-limit lookup reads it. */
export interface LimitFix {
  gnssValid: boolean;
  /** The row's known speed, m/s; null when unknown. */
  speedMps: number | null;
}

export interface EngineDeps {
  now(): number;
  /** A fresh `clientTripId` / event id. */
  newId(): string;
  limits: {
    /**
     * The cached limit for a fix, or null when nothing is cached (treated as unknown). `fix` is the
     * row's: the lookup holds the last limit while stopped, drops it on a lost fix, and asks for a
     * point answer after a run of unknown limits while moving.
     */
    lookup(lat: number, lng: number, course: number, fix?: LimitFix): LimitSample | null;
    /**
     * The limit from the stored tiles, read as it is asked for (SQLite, never the network), for a
     * replayed row: a journal arrives in a burst, faster than `lookup`'s reads land, and its rows are
     * where the car was. Absent, replayed rows take `lookup` too.
     */
    lookupStored?(lat: number, lng: number, course: number): Promise<LimitSample | null>;
    /** Warm the cache along the heading; called once per `PREFETCH_EVERY_M` travelled. */
    prefetch(lat: number, lng: number, course: number): void;
  };
  /** A fresh detector suite for each drive. */
  createDetectors(): DetectorSuite;
  /** The per-row detector context minus `warmupEndsAt`, which the engine knows: the phone's platform. */
  ctx(): Omit<DetectorContext, 'warmupEndsAt'>;
  onAlert(alert: AlertEvent): void;
  /** Every `CHECKPOINT_ROWS` rows and before finalize. Owns persistence; a rejection leaves the rows pending. */
  onCheckpoint(session: Readonly<TripSession>): Promise<void>;
  /** Once per drive with the closed session; the finalizer stores and queues it. */
  onFinalize(session: Readonly<TripSession>): Promise<void>;
  /** "Not driving?": the open drive is discarded; drop what was stored. Nothing is scored or uploaded. */
  onCancel(session: Readonly<TripSession>): Promise<void>;
  /**
   * The host holds the automatic ends (a Start-card drive still waiting for driving speed, which the
   * host ends itself when its wait runs out): while true, the still and walking ends wait and only
   * the 12 h cap ends the drive. Default: never held.
   */
  holdEnds?(): boolean;
  /**
   * The known parking spots for the open drive (the ends of the latest kept drives and the saved
   * places; the host reads them as the drive opens): a minute stopped within 75 m of one ends it
   * (`motion.ts`). Default: none.
   */
  parkingSpots?(): readonly { lat: number; lng: number }[];
  /**
   * The saved places, with who they are and where the driver usually parks at each, for the open
   * drive (the host reads them as the drive opens): a walk from a stop within 100 m of one the car had
   * left ends it (`motion.ts`). Default: none.
   */
  places?(): readonly PlaceSpot[];
  /**
   * iOS: since when the paired car or CarPlay has been gone, continuously, in the open drive that
   * had it (native's debounced `goneSince`), or null: 15 s of it with the car not over 3 mph since
   * ends the drive (`motion.ts`). Default: never.
   */
  carGoneSince?(): number | null;
  /** Failures that must not stop the engine (a finalizer that threw, a subscriber that threw). */
  onError?(err: unknown): void;
}

/** A drive the previous process was recording, rebuilt from its durable rows (`rebuildFromSamples`). */
export interface AdoptedTrip {
  session: TripSession;
  detectors: DetectorSuite;
}

export type EngineEvent =
  /**
   * A confirmed drive. `ts`: its traced-back start; `clientTripId`: native's drive id (default a
   * fresh one); `continues`: the phone's previous drive ended within `MERGE_GAP_S` (no warm-up).
   */
  | {
      type: 'start';
      ts: number;
      clientTripId?: string;
      origin: DriveOrigin;
      continues: boolean;
      startSource?: StartSource;
      startPlace?: { lat: number; lng: number } | null;
    }
  /**
   * A row. `replay`: one taken in again or late (a native journal drained): its alerts are told (the host plays nothing for them)
   * but never shown (`lastAlert`) or shaken (`lastShake`), as old news. `unseen`: one taken in with
   * RoadWise not in front: its alerts are told (the host plays nothing for them) but never shown or
   * shaken either, so nothing flashes when the driver comes back.
   */
  | { type: 'row'; row: FeatureRow; replay?: boolean; unseen?: boolean }
  /**
   * An OS motion-activity report (`parseActivity`), for the walking end and the parking spot's
   * in-a-vehicle guard (`motion.ts`). `ts`: the host's clock at arrival, used only before the
   * drive's first row (and while idle, for the guard).
   */
  | { type: 'motion'; activity: MotionActivity; ts: number }
  /**
   * An end. Without `cause`, a manual end (the End swipe, the notification's End drive, sign-out):
   * cut after 2 min standing still. With one (native stopped sensing on its own), cut at the last movement.
   */
  | { type: 'end'; ts: number; cause?: EndCause }
  /** "Not driving?": the drive is discarded (`deps.onCancel`), never finalized. Only while recording. */
  | { type: 'cancel'; ts: number }
  /**
   * Let the open drive go without ending it: checkpointed as it stands and left `recording` in
   * storage, for a later launch to take up (a journal that could not be read to its end). Only
   * while recording.
   */
  | { type: 'release'; ts: number }
  /** The host's one timer: the automatic end (`autoEndAt`) or the place arrival (`arriveAt`) may have passed with no row. */
  | { type: 'tick'; ts: number }
  /** Continue a drive the previous process was recording. Applied only while idle. */
  | { type: 'adopt'; trip: AdoptedTrip; ts: number };

export interface Engine {
  /** Serialised: a dispatch never starts before the previous one has settled. */
  dispatch(event: EngineEvent): Promise<void>;
  /** A frozen copy of the current state. */
  snapshot(): EngineSnapshot;
  /** The open session, read-only, or null. */
  session(): Readonly<TripSession> | null;
  /** Called with a fresh snapshot after every state change; returns the unsubscribe. */
  subscribe(fn: (snapshot: EngineSnapshot) => void): () => void;
  /**
   * A GPS fix's speed the moment it lands (native's `speed` event), for the screen's number only.
   * Not serialised behind the rows: it changes nothing but the display speed, at once, and only
   * while recording.
   */
  speed(fix: SpeedFix): void;
}
