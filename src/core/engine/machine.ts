// The drive state machine (product spec "Starting and ending a drive"; modes plan §3.4, §3.9).
//
//   idle → recording → finalizing → idle
//
// A drive starts only on `start` (the host's confirmation: native noticed driving, or the Start
// card's waiting session saw 10 mph held 15 s; `ts` is the traced-back start) or `adopt` (a drive
// the previous process was recording). It ends on `end` (the
// swipe-to-end, or native's own stop with its cause), by itself once the car has not moved for
// `IDLE_END_S` (`session.autoEndAt`) or at `MAX_DRIVE_MS`, or when the driver walks away, 10 s
// after a reported walk began (the report standing 3 s at least) with the car at 3 mph or slower,
// or at a walker's pace with the phone carried (`motion` reports; `motion.ts` W1/W2), or once the
// pedometer counts a walk (`motion.ts` step walk), or after a minute stopped at a known parking
// spot (`motion.ts`; the spots are the host's, `deps.parkingSpots`), or 15 s after the paired car
// or CarPlay went with the car not over 3 mph since (`deps.carGoneSince`), or 5 s into a reported
// walk with the car stopped at a saved place it had been 300 m or more from (`motion.ts` place
// arrival; `deps.places`). Every end
// but a prompt manual one closes the drive where the car last moved (`closeAtLastMovement`; a
// walking end at or before the walk began): a manual end `MANUAL_CUT_AFTER_S` or more after the
// idle clock's base is cut too, a sooner one ends at the tap. `cancel` ("Not driving?") discards the drive: never finalized.
//
// Alerts (`deps.onAlert`; the HUD shows `lastAlert`): speeding as the car first passes the speeding
// line, then the chime again while the row stays over it (`speedingRepeatS`; sounded only, never
// `lastAlert`); a hard brake, start or turn the row it is confirmed; a
// phone pickup the row it is confirmed, then again (sounded only) as its time in hand reaches 15 s
// and every 60 s more (`detectors/phoneUse.ts`). The halo shakes (`lastShake`) on a hard event and
// a phone pickup and a speeding episode as they alert (never on a repeat); two on one row are one
// shake, the later key's. Where a phone alert plays is the host's call.
//
// Weather warnings (alert-only, never events or points; `AlertEvent.road` names the condition): the
// weather "Slow down" as the car first passes the speeding line of the limit the road state lowered,
// once per stretch and only outside a speeding episode, and not while the speeding detector's
// settling grace holds a just-changed limit (`createLimitSettle`), then its chime on speeding's
// cadence while the band holds it (`speedingWeather`: over the weather line, not over the speeding
// line; a speeding episode that ends with the car still over the weather line falls back to it
// silently); and a hard
// brake, start or turn confirmed at the grip's lines but under the dry one. They sound, show and
// shake like the regular warning of their kind, at tier minor.
//
// A reducer over one explicit state, driven by 1 Hz rows and a few events through a serialised
// `dispatch`; the only clock is the `ts` on what comes in. Everything the engine wants done —
// persistence, sound, scoring — goes out through callbacks.
import { MOVING_MIN_MPH, type EventType, type Tier } from '@scoring';

import { speedingRepeatS } from '@/core/alerts/policy';
import { knownSpeed, knownSpeedMph, limitShownMph, MPS_PER_MPH, ROW_MS, UNKNOWN_LIMIT } from '@/core/detectors/common';
import { createLimitSettle, type LimitSettle } from '@/core/detectors/speeding';
import { judgedLimitMph, type RoadCondition } from '@/core/road';
import { MAX_DRIVE_MS } from '@/data/sync/payload';

import type { MotionActivity } from '@drive-sense';

import type { AdoptedTrip, AlertEvent, EndCause, Engine, EngineDeps, EngineEvent, EngineSnapshot, EngineStatus, EventShake, PlaceSpot, TripSession } from './engine.types';
import { nextBearing, NO_BEARING, type DisplayBearing } from './displayBearing';
import { limitReadMph, nextDisplayLimit, NO_DISPLAY_LIMIT, type DisplayLimit } from './displayLimit';
import { displayFix, displayRow, type DisplaySpeed } from './displaySpeed';
import {
  ARRIVE_WALK_MS,
  calmFor,
  carGoneEnds,
  carStillDriving,
  fastRow,
  footReading,
  nearSpot,
  nextCreep,
  nextArrive,
  notePlacesLeft,
  noteSteps,
  ON_FOOT_DROP_MS,
  PARK_STOP_MS,
  STEP_CALM_MS,
  stepWalk,
  vehicleReading,
  WALK_END_MS,
  WALK_STAND_MIN_MS,
  walkFrom,
  walkMisread,
  welcomeAt,
  type ArriveClock,
  type CreepClock,
  type StepMark,
  type WalkFrom,
} from './motion';
import { appendRow, autoEndAt, closeAtLastMovement, closeSession, createSession, idleSince, limitFlags, noteWarmup, snapshotSession } from './session';
import type { DetectorContext, DetectorSuite, FeatureRow, LimitSample } from './types';

/** Speed-limit tiles are prefetched once per this much distance, never per fix, and never from a replayed row. */
export const PREFETCH_EVERY_M = 1000;
/** Rows between checkpoints (30 s at 1 Hz). */
export const CHECKPOINT_ROWS = 30;
/** At or below this (known) the car is stopped; above it the UI is locked out. */
export const STOPPED_MPS = MOVING_MIN_MPH * MPS_PER_MPH;
/** A manual end this long after the idle clock's base (the car standing still) is cut at the last movement. */
export const MANUAL_CUT_AFTER_S = 120;
/** The compass takes the GPS course only at this speed or faster (5 mph): slower, the course is noise and the last one holds. */
export const COURSE_MIN_MPS = 5 * MPS_PER_MPH;

/** The speeding episode (or the weather "Slow down" stretch) the alerts follow, and its last sound. */
interface SpeedingAlerts {
  id: string;
  /** Row clock of its last sound (the first alert or a repeat). */
  lastSoundAt: number;
}

interface Seen {
  row: FeatureRow;
  limit: LimitSample;
  limitMph: number | null;
}

const noop = (): void => {};
const NO_PLACES: readonly PlaceSpot[] = [];

/**
 * The halo's tint ratio: the speed the screen shows over the limit the sign shows (1 = at the
 * limit), or null while the sign shows "-". Display only, read straight off the two numbers the
 * driver sees, so the colour moves the moment the speed passes the sign: no warm-up, no GPS or
 * match gate beyond the sign's own, and a class default or a held limit tints like a posted one.
 */
export function tintRatio(speedMps: number, limitMph: number | null): number | null {
  if (limitMph === null || !(limitMph > 0) || !Number.isFinite(speedMps)) return null;
  return Math.max(0, speedMps) / MPS_PER_MPH / limitMph;
}

export function createEngine(deps: EngineDeps): Engine {
  let status: EngineStatus = 'idle';
  let session: TripSession | null = null;
  let suite: DetectorSuite | null = null;
  let seen: Seen | null = null;
  /** The speed the screen shows, as of the last fix or row (`displaySpeed.ts`). */
  let shown: DisplaySpeed | null = null;
  /** The limit the sign shows, as of the last row (`displayLimit.ts`). */
  let shownLimit: DisplayLimit = NO_DISPLAY_LIMIT;
  /**
   * The latest on-foot report still standing (`motion.ts`): `since` when the walk began, `at` when it
   * arrived, both on the row clock; `from` the first good row with a step count after it (or null).
   * Null when none, or once cleared or cancelled by driving.
   */
  let foot: { since: number; at: number; from: WalkFrom | null } | null = null;
  /** The drive's rows' pedometer counts within the step window (`motion.ts` `noteSteps`). */
  let stepLog: StepMark[] = [];
  /** The drive's last row with a trusted GPS speed over 3 mph (`motion.ts` `fastRow`), or null. */
  let lastFastAt: number | null = null;
  /** The slow stretch under way (`motion.ts` `nextCreep`), and the last row the car was seen creeping on, or null. */
  let creep: CreepClock | null = null;
  let lastCreepAt: number | null = null;
  /**
   * When the latest confident report not in a vehicle and the latest confident in-a-vehicle report
   * arrived (`motion.ts` `vehicleReading`; the row clock while recording, the host's clock before),
   * or null: the parking spot's evidence.
   */
  let lastClearAt: number | null = null;
  let lastVehicleAt: number | null = null;
  /** The place-arrival clock (`motion.ts` `nextArrive`), or null while it is not running. */
  let arrive: ArriveClock | null = null;
  /** The saved places the car has been more than 300 m from during the drive (`notePlacesLeft`), by id. */
  let placesLeft: ReadonlySet<string> = new Set();
  /** The places list `placesLeft` has read the whole track against (the host's, read as the drive opens). */
  let placesScanned: readonly PlaceSpot[] | null = null;
  let prefetchedAtM: number | null = null;
  let lastAlert: EngineSnapshot['lastAlert'] = null;
  /** The latest event the halo shakes on, or null. */
  let lastShake: EventShake | null = null;
  /** The last GPS course taken (`COURSE_MIN_MPS`), held until the next. */
  let course: number | null = null;
  /** The compass's bearing from where the car went (`displayBearing.ts`), held while stopped. */
  let bearing: DisplayBearing = NO_BEARING;
  /** The speeding episode the alerts follow (`speedingAlertsOn`), or null. */
  let speeding: SpeedingAlerts | null = null;
  /** The weather "Slow down" stretch the alerts follow (`weatherSpeedingAlertsOn`), or null. */
  let weatherSpeeding: SpeedingAlerts | null = null;
  /** The speeding detector's settling grace, on the same rows: the weather "Slow down" waits it out too. */
  let limitSettle: LimitSettle = createLimitSettle();

  const listeners = new Set<(snapshot: EngineSnapshot) => void>();
  let version = 0;
  let notified = 0;
  const touch = (): void => {
    version += 1;
  };

  function notify(): void {
    if (version === notified) return;
    notified = version;
    const current = snapshot();
    for (const fn of listeners) {
      try {
        fn(current);
      } catch (err) {
        deps.onError?.(err);
      }
    }
  }

  function setStatus(next: EngineStatus): void {
    status = next;
    touch();
    notify();
  }

  function report(err: unknown): void {
    if (deps.onError) deps.onError(err);
    else throw err;
  }

  /** The host holds the automatic ends (a Start-card drive still waiting): only the 12 h cap applies. */
  const held = (): boolean => deps.holdEnds?.() === true;

  /** The row being taken in is a replay (`EngineEvent` row `replay`): its alerts are told, never shown or shaken. */
  let replaying = false;
  /** The row being taken in came with RoadWise not in front (`EngineEvent` row `unseen`): its alerts are told, never shown or shaken. */
  let unseen = false;

  function snapshot(): EngineSnapshot {
    const row = seen?.row ?? null;
    const speed = row === null ? null : knownSpeed(row);
    const recording = status === 'recording';
    const open = suite?.openSpeeding() ?? null;
    const weather = recording && suite !== null ? weatherHold(suite) : null;
    // The sign's limit as the newest row's road state judges it: the tint starts there.
    const judged = shownLimit.mph === null ? null : judgedLimitMph(shownLimit.mph, row?.road);
    return Object.freeze({
      status,
      clientTripId: session?.clientTripId ?? null,
      origin: recording ? (session?.origin ?? null) : null,
      startedAt: session?.startedAt ?? null,
      lastRowTs: row?.ts ?? null,
      speedMps: shown?.mps ?? 0,
      speedAccelMps2: shown?.accel ?? 0,
      speedAt: shown?.kf != null ? shown.at : null,
      // Never "—" during a drive: 0 until the first fix (`displaySpeed.ts`).
      speedKnown: session !== null || shown !== null,
      rowSpeedMps: speed,
      limit: Object.freeze({ ...(seen?.limit ?? UNKNOWN_LIMIT) }),
      limitMph: shownLimit.mph,
      judgedLimitMph: judged,
      speedingTier: recording && open !== null ? open.tier : null,
      speedingRatio: recording ? tintRatio(shown?.mps ?? 0, judged) : null,
      speedingWeather: weather,
      speedingOver: recording && (open !== null || weather !== null),
      courseDeg: recording ? course : null,
      bearingDeg: recording ? bearing.deg : null,
      bearingSource: recording && bearing.deg !== null ? 'track' : null,
      lastShake: recording ? lastShake : null,
      stopped: recording && speed !== null && speed <= STOPPED_MPS,
      autoEndAt: recording && session !== null ? (held() ? session.startedAt + MAX_DRIVE_MS : autoEndAt(session)) : null,
      arriveAt: recording && session !== null && session.droveAt !== null && !held() ? arriveDue(session) : null,
      drove: recording && session !== null && session.droveAt !== null,
      distanceM: session?.distanceM ?? 0,
      // The last known speed holds the lockout through a dropout, and after an adopt (the rebuilt session's).
      lockedOut: recording && (session?.lastSpeed?.mps ?? 0) > STOPPED_MPS,
      lastAlert,
    });
  }

  function clearTrip(): void {
    session = null;
    suite = null;
    seen = null;
    shown = null;
    shownLimit = NO_DISPLAY_LIMIT;
    foot = null;
    stepLog = [];
    resetSlow();
    resetArrive();
    prefetchedAtM = null;
    lastAlert = null;
    lastShake = null;
    course = null;
    bearing = NO_BEARING;
    speeding = null;
    weatherSpeeding = null;
    limitSettle = createLimitSettle();
    touch();
  }

  function resetSlow(): void {
    lastFastAt = null;
    creep = null;
    lastCreepAt = null;
  }

  /**
   * What `row` says of a car in slow traffic: its last row over 3 mph, its creep, and (once the
   * drive has reached driving speed) a standing on-foot report the pedometer disproves, which goes.
   */
  function noteSlow(row: FeatureRow): void {
    if (fastRow(row)) lastFastAt = row.ts;
    const c = nextCreep(creep, row);
    creep = c.clock;
    if (c.crept) lastCreepAt = row.ts;
    if (foot === null || session === null || session.droveAt === null) return;
    if (foot.from === null) foot.from = walkFrom(row);
    else if (walkMisread(foot.from, row)) foot = null;
  }

  function resetArrive(): void {
    arrive = null;
    placesLeft = new Set();
    placesScanned = null;
  }

  /**
   * The place-arrival clock after `row` (already appended to the track). A places list not yet read
   * against the drive (the drive's first rows, an adopted drive, the host's list landing) is checked
   * against the whole track first, so leaving a place counts from the drive's start.
   */
  function noteArrive(s: TripSession, row: FeatureRow): void {
    const places = deps.places?.() ?? NO_PLACES;
    if (places !== placesScanned) {
      placesScanned = places;
      placesLeft = notePlacesLeft(placesLeft, s.track, places);
    } else if (row.gnssValid) {
      placesLeft = notePlacesLeft(placesLeft, [row], places);
    }
    arrive = places.length === 0 ? null : nextArrive(arrive, row, places, placesLeft);
  }

  /** An alert the HUD shows (`lastAlert`; never one on a replayed or unseen row) and the alert layer plays. */
  function alert(id: string, type: EventType, tier: Tier, at: number, road?: RoadCondition): void {
    const event: AlertEvent = road === undefined ? { id, type, tier, at } : { id, type, tier, at, road };
    if (!replaying && !unseen) {
      lastAlert = event;
      touch();
    }
    tell(event);
  }

  function tell(event: AlertEvent): void {
    try {
      deps.onAlert(event);
    } catch (err) {
      deps.onError?.(err);
    }
  }

  /** The halo shakes for `key` on the row at `at`; a later shake on the same row replaces it (one shake per row). Never on a replayed or unseen row. */
  function shake(key: string, at: number, tier: Tier): void {
    if (replaying || unseen) return;
    lastShake = { key, at, tier };
    touch();
  }

  /**
   * Speeding: the alert ("Slow down") and the halo's shake on the episode's first over row
   * (`lastAlert`): it is an event from there. Then, while the row stays over the line, the chime
   * again every `speedingRepeatS` (sounded only, never shaken).
   */
  function speedingAlertsOn(row: FeatureRow, det: DetectorSuite): void {
    const ep = det.speedingEpisode();
    if (ep === null) {
      speeding = null;
      return;
    }
    const open = det.openSpeeding();
    if (speeding === null || speeding.id !== ep.id) {
      speeding = { id: ep.id, lastSoundAt: row.ts };
      if (ep.over && open !== null) {
        alert(ep.id, 'speeding', open.tier, row.ts);
        shake(ep.id, row.ts, open.tier);
      }
      return;
    }
    if (!ep.over || open === null) return;
    const overMph = det.speedingNow()?.overMph ?? 0;
    if (row.ts - speeding.lastSoundAt < speedingRepeatS(overMph, (row.ts - ep.startedAt) / 1000) * 1000) return;
    speeding.lastSoundAt = row.ts;
    tell({ id: ep.id, type: 'speeding', tier: open.tier, at: row.ts, repeat: true });
  }

  /**
   * The weather "Slow down" the band holds: the stretch's condition while the row is over the
   * weather line and not over the speeding line (the speeding "Slow down" holds then), once the
   * alerts follow the stretch (`weatherSpeedingAlertsOn`), else null.
   */
  function weatherHold(det: DetectorSuite): RoadCondition | null {
    const st = det.weatherSpeeding();
    return st !== null && st.over && det.openSpeeding() === null && weatherSpeeding?.id === st.id ? st.road : null;
  }

  /**
   * The weather "Slow down": the alert and the halo's shake on the stretch's first over row out of
   * the speeding detector's settling grace (`limitSettle`: a just-changed limit may be the road just
   * left), only when no speeding episode is open (in one, the speeding alert is the warning, and a
   * speeding episode ending with the car still over the weather line falls back to it silently).
   * The alerts follow the stretch from that row. Then, while the band holds it (`weatherHold`), the
   * chime again on speeding's cadence (`speedingRepeatS`, from the stretch's start), its clock
   * following speeding's chimes while the speeding line holds the band. Never an event. On a row a scored alert (a hard brake, start or turn) is shown, that
   * one stays the one shown and shaken: the weather alert is only sounded.
   */
  function weatherSpeedingAlertsOn(row: FeatureRow, det: DetectorSuite): void {
    const st = det.weatherSpeeding();
    if (st === null) {
      weatherSpeeding = null;
      return;
    }
    if (weatherSpeeding === null || weatherSpeeding.id !== st.id) {
      if (!st.over || limitSettle.settling()) return;
      weatherSpeeding = { id: st.id, lastSoundAt: row.ts };
      if (st.over && det.speedingEpisode() === null) {
        if (lastAlert !== null && lastAlert.at === row.ts && lastAlert.road === undefined) {
          tell({ id: st.id, type: 'speeding', tier: 'minor', at: row.ts, road: st.road });
        } else {
          alert(st.id, 'speeding', 'minor', row.ts, st.road);
          shake(st.id, row.ts, 'minor');
        }
      }
      return;
    }
    if (det.openSpeeding() !== null) {
      weatherSpeeding.lastSoundAt = Math.max(weatherSpeeding.lastSoundAt, speeding?.lastSoundAt ?? row.ts);
      return;
    }
    if (!st.over) return;
    if (row.ts - weatherSpeeding.lastSoundAt < speedingRepeatS(st.overMph, (row.ts - st.startedAt) / 1000) * 1000) return;
    weatherSpeeding.lastSoundAt = row.ts;
    tell({ id: st.id, type: 'speeding', tier: 'minor', at: row.ts, repeat: true, road: st.road });
  }

  // --- recording --------------------------------------------------------------------------------

  function maybePrefetch(row: FeatureRow, distanceM: number): void {
    if (!row.gnssValid) return;
    if (prefetchedAtM !== null && distanceM - prefetchedAtM < PREFETCH_EVERY_M) return;
    deps.limits.prefetch(row.lat, row.lng, row.course);
    prefetchedAtM = distanceM;
  }

  /** Persist the rows not yet durable, if any; a failure leaves them pending for the next try. */
  async function checkpoint(s: TripSession): Promise<void> {
    if (s.pending.length === 0) return;
    const n = s.pending.length;
    await deps.onCheckpoint(snapshotSession(s));
    s.pending.splice(0, n);
    s.checkpointTs = s.lastRowTs;
  }

  async function processRow(row: FeatureRow): Promise<void> {
    const s = session as TripSession;
    const det = suite as DetectorSuite;
    // A replayed row waits for the stored tiles: a journal comes in a burst, faster than the live
    // lookup's reads land, so it would find none yet, and it never asks the network along the old route.
    const limits = deps.limits;
    const limit =
      (replaying && limits.lookupStored !== undefined
        ? row.gnssValid
          ? await limits.lookupStored(row.lat, row.lng, row.course)
          : null
        : limits.lookup(row.lat, row.lng, row.course, { gnssValid: row.gnssValid, speedMps: knownSpeed(row) })) ?? UNKNOWN_LIMIT;
    // The sign's number: a posted limit or a confident class default. The detectors judge the row
    // against `limit` themselves (`limitMphFor`), which refuses a default.
    seen = { row, limit, limitMph: limitShownMph(row, limit) };
    const speedMps = knownSpeed(row);
    if (row.course >= 0 && row.course <= 360 && speedMps !== null && speedMps >= COURSE_MIN_MPS) course = row.course % 360;
    // Replayed rows too: where the car went is a fact, whenever it is taken in.
    bearing = nextBearing(bearing, row);
    shown = displayRow(shown, row, knownSpeed(row));
    // A row that read a road's limit the sign can't show ends the hold when it names another number,
    // or the speed is past the held limit's line (`displayLimit.ts`); the halo's tint follows the sign.
    shownLimit = nextDisplayLimit(shownLimit, row.ts, seen.limitMph, { readMph: limitReadMph(row, limit), speedMph: knownSpeedMph(row) });
    touch();
    noteWarmup(s, row);
    const ctx: DetectorContext = { ...deps.ctx(), warmupEndsAt: s.warmup.endsAt };
    const closed = det.push(row, limit, ctx);
    limitSettle.push(row, limit);
    s.events.push(...closed);
    // A hard brake, start or turn is told the row it is confirmed (one alert per episode, its tier
    // so far), never when its event is released after the veto window: the detector tells every
    // episode that counts on or before the row that releases it.
    // A weather warning first: on the same row the scored one is the one shown.
    for (const a of det.weatherHarshAlerts()) {
      alert(a.id, a.type, a.tier, row.ts, a.road);
      shake(a.id, row.ts, a.tier);
    }
    for (const a of det.harshAlerts()) {
      alert(a.id, a.type, a.tier, row.ts);
      shake(a.id, row.ts, a.tier);
    }
    speedingAlertsOn(row, det);
    weatherSpeedingAlertsOn(row, det);
    // A phone pickup: the alert (`lastAlert`) and the shake the row it confirms; a repeat is sounded only.
    for (const a of det.phoneAlerts()) {
      if (a.repeat) {
        tell({ id: a.id, type: 'phone_pickup', tier: a.tier, at: row.ts, repeat: true });
      } else {
        alert(a.id, 'phone_pickup', a.tier, row.ts);
        shake(a.id, row.ts, a.tier);
      }
    }
    appendRow(s, row, { unsafe: det.unsafe(), limitUsable: det.speedingNow() !== null, platform: ctx.platform, ...limitFlags(row, limit) });
    noteSlow(row);
    stepLog = noteSteps(stepLog, row);
    noteArrive(s, row);
    // A replayed row is where the car was, not where it is going: the tiles ahead are asked for from
    // the first live row (the drive's distance so far does not count against it).
    if (!replaying) maybePrefetch(row, s.distanceM);

    if (await endIfDue(row.ts + ROW_MS)) return;
    if (await checkArrived(row.ts + ROW_MS)) return;
    if (await checkFoot(row.ts + ROW_MS)) return;
    if (await checkSteps(row.ts + ROW_MS)) return;
    if (await checkParked(row.ts + ROW_MS)) return;
    if (await checkCarGone(row.ts + ROW_MS)) return;
    if (s.rowsCount % CHECKPOINT_ROWS === 0) {
      try {
        await checkpoint(s);
      } catch (err) {
        report(err);
      }
    }
  }

  // --- finalizing -------------------------------------------------------------------------------

  /**
   * The automatic end, checked at `t` (a row's end or a tick): at `MAX_DRIVE_MS` (cause `limit`) or
   * at `autoEndAt` (cause `stopped`), cut at the last movement. True when it ended the drive. A
   * replayed row never runs the `stopped` end while the drive has not yet been at driving speed
   * (`droveAt` null): a traced start can sit minutes of crawl before the rows that confirmed the
   * drive, and those rows come later in the same replay. The first live row or tick judges it.
   */
  async function endIfDue(t: number): Promise<boolean> {
    const s = session as TripSession;
    if (t - s.startedAt >= MAX_DRIVE_MS) {
      await finalize((open) => closeAtLastMovement(open, 'limit'));
      return true;
    }
    if (held()) return false;
    if (replaying && s.droveAt === null) return false;
    if (t >= autoEndAt(s)) {
      await finalize((open) => closeAtLastMovement(open, 'stopped'));
      return true;
    }
    return false;
  }

  /**
   * The walking end at `t` (row clock), once the standing on-foot report's walk began `WALK_END_MS`
   * ago (`since`, the phone's own date for it) and the report has stood `WALK_STAND_MIN_MS` (`at`,
   * its arrival): a report that arrives late ends the drive soon after. A report is void for good
   * once the car has been at driving speed at or after the moment its walk began
   * (`session.lastDroveAt` ≥ `since`: two driving rows in a row, the second at or after it), however
   * late the report came: only a walk that began after the car was last at driving speed counts. W1
   * (the car reached driving speed): unless the car may still be driving (`carStillDriving`: the
   * last known speed over 3 mph and `WALK_STALE_FIX_MS` old or less, a walker's own pace from a
   * carried phone excepted). W2 (it never did): only once the drive is `ON_FOOT_DROP_MS` old. Cut
   * at the last movement at or before the walk began. True when it ended the drive.
   */
  async function checkFoot(t: number): Promise<boolean> {
    if (foot === null || status !== 'recording' || held()) return false;
    const s = session as TripSession;
    // The car drove after the walk began: whatever the report said, it was a misread (or the walk to the car).
    if (s.lastDroveAt !== null && s.lastDroveAt >= foot.since) {
      foot = null;
      return false;
    }
    if (t - foot.since < WALK_END_MS || t - foot.at < WALK_STAND_MIN_MS) return false;
    if (s.droveAt === null) {
      if (t - s.startedAt < ON_FOOT_DROP_MS) return false;
    } else if (carStillDriving(s.lastSpeed, t)) {
      return false;
    }
    const since = foot.since;
    await finalize((open) => closeAtLastMovement(open, 'walking', { notAfter: since }));
    return true;
  }

  /**
   * The step walk at `t` (row clock): the pedometer counted a walk (`stepWalk`) and the car has had
   * no trusted fix over 3 mph in the last `STEP_CALM_MS`. A drive that never reached driving speed
   * only once it is `ON_FOOT_DROP_MS` old (W2). A walking end, cut at the last movement at or before
   * the first of the steps. True when it ended the drive.
   */
  async function checkSteps(t: number): Promise<boolean> {
    if (status !== 'recording' || held()) return false;
    const s = session as TripSession;
    const walk = stepWalk(stepLog);
    if (walk === null || !calmFor(lastFastAt, t, STEP_CALM_MS)) return false;
    if (s.droveAt === null && t - s.startedAt < ON_FOOT_DROP_MS) return false;
    await finalize((open) => closeAtLastMovement(open, 'walking', { notAfter: walk.since }));
    return true;
  }

  /**
   * The known parking spot at `t` (row clock): once the drive has reached driving speed, no trusted
   * fix over 3 mph and no creep (`motion.ts` `nextCreep`: a jam) for `PARK_STOP_MS`, the last fix within `PARK_NEAR_M` of a spot the host gave
   * (`deps.parkingSpots`), and positive evidence the car is parked: a confident report not in a
   * vehicle arrived since the stop began, with no confident in-a-vehicle report after it. With no
   * such report the rule never applies (the 5-min still end remains). A still end (`stopped`), cut at the last movement. Never on a replayed row: the motion
   * reports that guard it never come with one. True when it ended the drive.
   */
  async function checkParked(t: number): Promise<boolean> {
    if (status !== 'recording' || held() || replaying) return false;
    const s = session as TripSession;
    if (s.droveAt === null || s.lastFix === null || !calmFor(lastFastAt, t, PARK_STOP_MS) || !calmFor(lastCreepAt, t, PARK_STOP_MS)) return false;
    // The stop began at the end of the last fast row (never null here: driving rows are fast).
    const stopAt = (lastFastAt ?? s.startedAt) + ROW_MS;
    if (lastClearAt === null || lastClearAt < stopAt || (lastVehicleAt !== null && lastVehicleAt >= lastClearAt)) return false;
    const spots = deps.parkingSpots?.() ?? [];
    if (spots.length === 0 || !nearSpot(s.lastFix, spots)) return false;
    await finalize((open) => closeAtLastMovement(open, 'stopped'));
    return true;
  }

  /**
   * The car-link end at `t` (row clock): the paired car or CarPlay gone 10 s with no trusted fix over
   * 3 mph since (`motion.ts` `carGoneEnds`, from `deps.carGoneSince`). A still end, cut at the last
   * movement. Never on a replayed row (the link's state is now, not then). True when it ended the drive.
   */
  async function checkCarGone(t: number): Promise<boolean> {
    if (status !== 'recording' || held() || replaying) return false;
    const s = session as TripSession;
    if (!carGoneEnds(deps.carGoneSince?.() ?? null, s.startedAt, lastFastAt, t)) return false;
    await finalize((open) => closeAtLastMovement(open, 'stopped'));
    return true;
  }

  /**
   * When the place arrival would end the drive (row clock): the car at a saved place it had left
   * (the arrival clock) with a standing on-foot report not void by driving since its walk began,
   * `ARRIVE_WALK_MS` after the walk began and `WALK_STAND_MIN_MS` after the report arrived. Null
   * when it can't yet.
   */
  function arriveDue(s: TripSession): number | null {
    if (arrive === null || foot === null) return null;
    if (s.lastDroveAt !== null && s.lastDroveAt >= foot.since) return null;
    return Math.max(foot.since + ARRIVE_WALK_MS, foot.at + WALK_STAND_MIN_MS);
  }

  /**
   * The saved place at `t` (row clock, a tick or a motion report): once the drive has reached
   * driving speed, the car is at a place it had left (`motion.ts` `nextArrive`) and the driver has
   * been walking `ARRIVE_WALK_MS` (`arriveDue`). A walking end carrying the place (`endPlace`), cut
   * at the last movement at or before the walk began. Checked before the plain walking end, so a
   * walk at a saved place always ends here. True when it ended the drive.
   */
  async function checkArrived(t: number): Promise<boolean> {
    if (status !== 'recording' || held() || arrive === null || foot === null) return false;
    const s = session as TripSession;
    if (s.droveAt === null) return false;
    const due = arriveDue(s);
    if (due === null || t < due) return false;
    const place = arrive.place;
    const since = foot.since;
    await finalize((open) => {
      const closed = closeAtLastMovement(open, 'walking', { notAfter: since });
      // The Welcome only where the car surely stopped at the place, not at a house down the street.
      return Object.freeze({ ...closed, endPlace: welcomeAt(closed.lastFix, place) ? { id: place.id, kind: place.kind, name: place.name } : null });
    });
    return true;
  }

  /** What a report says of a car, kept whatever the state (`lastClearAt`, `lastVehicleAt`): `t` is when it arrived. */
  function noteVehicle(a: MotionActivity, t: number): void {
    const reading = vehicleReading(a);
    if (reading === 'vehicle') lastVehicleAt = t;
    else if (reading === 'clear') lastClearAt = t;
  }

  /**
   * An activity report; `ts` is the host's clock, used only before the drive's first row. Every
   * time is on the row clock: the end of the latest row. The walking end only while recording; what
   * it says of a car (`noteVehicle`) whatever the state.
   */
  async function onMotion(a: MotionActivity, ts: number): Promise<void> {
    const t = status === 'recording' && seen !== null ? seen.row.ts + ROW_MS : ts;
    noteVehicle(a, t);
    if (status !== 'recording') return;
    const s = session as TripSession;
    const reading = footReading(a);
    const dueBefore = arriveDue(s);
    if (reading === 'clear') foot = null;
    else if (reading === 'onFoot' && foot === null) {
      // A walk that began before the car was last at driving speed (a late or replayed report of
      // the walk to the car, or a misread the driving since contradicts) is void at once in `checkFoot`.
      foot = { since: Math.min(Math.max(a.ts, s.startedAt), t), at: t, from: null };
    }
    // The place arrival's deadline (`arriveAt`, the host's timer) moves with the walk.
    if (s.droveAt !== null && !held() && arriveDue(s) !== dueBefore) touch();
    // A repeat on-foot report (a confidence change, walking to running) keeps the first one's times.
    if (await checkArrived(t)) return;
    await checkFoot(t);
  }

  /** The End swipe (or any manual end) at `ts`: cut when the car had stood still `MANUAL_CUT_AFTER_S` or more. */
  function closeManual(open: TripSession, ts: number): Readonly<TripSession> {
    if (open.moved !== null && ts - idleSince(open) >= MANUAL_CUT_AFTER_S * 1000) return closeAtLastMovement(open, 'manual');
    return closeSession(open, ts, 'manual');
  }

  /** The end event: a manual end without a cause; native's own stop (its cause) is cut at the last movement. */
  function closeEnd(open: TripSession, ts: number, cause: EndCause | undefined): Readonly<TripSession> {
    return cause === undefined || cause === 'manual' ? closeManual(open, ts) : closeAtLastMovement(open, cause);
  }

  /**
   * Close the drive and hand it over exactly once. `close` turns the open session into the closed
   * one, after the detectors' last events are in. Whatever fails on the way, the engine returns to
   * idle so the next drive is not lost with this one; the first failure is reported after.
   */
  async function finalize(close: (open: TripSession) => Readonly<TripSession>): Promise<void> {
    const s = session as TripSession;
    const det = suite as DetectorSuite;
    setStatus('finalizing');
    let failure: { err: unknown } | null = null;
    try {
      try {
        await checkpoint(s);
      } catch (err) {
        failure = { err };
      }
      s.events.push(...det.flush());
      await deps.onFinalize(close(s));
    } catch (err) {
      failure ??= { err };
    } finally {
      clearTrip();
      setStatus('idle');
    }
    if (failure !== null) report(failure.err);
  }

  /**
   * "Not driving?": the drive is discarded, never finalized. `finalizing` while the host drops what
   * was stored (so the routes see a drive closing), then idle; a failure is reported after.
   */
  async function cancel(): Promise<void> {
    const s = session as TripSession;
    setStatus('finalizing');
    let failure: { err: unknown } | null = null;
    try {
      await deps.onCancel(snapshotSession(s));
    } catch (err) {
      failure = { err };
    } finally {
      clearTrip();
      setStatus('idle');
    }
    if (failure !== null) report(failure.err);
  }

  /** The drive goes from memory, unended: what it holds is checkpointed, and storage keeps it `recording`. */
  async function release(): Promise<void> {
    const s = session as TripSession;
    try {
      await deps.onCheckpoint(snapshotSession(s));
    } catch (err) {
      report(err);
    } finally {
      clearTrip();
      setStatus('idle');
    }
  }

  // --- events -----------------------------------------------------------------------------------

  async function start(e: Extract<EngineEvent, { type: 'start' }>): Promise<void> {
    if (status !== 'idle') return;
    foot = null;
    stepLog = [];
    resetSlow();
    resetArrive();
    const made = deps.createDetectors();
    session = createSession({
      clientTripId: e.clientTripId ?? deps.newId(),
      startedAt: Math.round(e.ts),
      origin: e.origin,
      continues: e.continues,
      startSource: e.startSource ?? null,
      startPlace: e.startPlace ?? null,
    });
    suite = made;
    limitSettle = createLimitSettle();
    setStatus('recording');
    // The trip row exists from the first second: a process death before the first checkpoint
    // (30 rows) still leaves a drive to continue or finalize.
    try {
      await deps.onCheckpoint(snapshotSession(session));
    } catch (err) {
      report(err);
    }
  }

  function adopt(trip: AdoptedTrip): void {
    if (status !== 'idle') return;
    session = {
      ...trip.session,
      track: trip.session.track.slice(),
      events: trip.session.events.slice(),
      pending: trip.session.pending.slice(),
    };
    suite = trip.detectors;
    limitSettle = createLimitSettle();
    foot = null;
    stepLog = [];
    resetSlow();
    resetArrive();
    // How long the car has stood is not known from the rebuilt session: as if it moved at its last row.
    lastFastAt = trip.session.lastRowTs;
    setStatus('recording');
  }

  async function reduce(e: EngineEvent): Promise<void> {
    switch (e.type) {
      case 'start':
        await start(e);
        return;
      case 'adopt':
        adopt(e.trip);
        return;
      case 'row': {
        if (status !== 'recording') return;
        const s = session as TripSession;
        if (s.lastRowTs !== null && e.row.ts <= s.lastRowTs) return;
        // A row that would carry the drive past `MAX_DRIVE_MS` is never taken in: the drive ends first.
        if (e.row.ts + ROW_MS > s.startedAt + MAX_DRIVE_MS) {
          await endIfDue(e.row.ts + ROW_MS);
          return;
        }
        replaying = e.replay === true;
        unseen = e.unseen === true;
        try {
          await processRow(e.row);
        } finally {
          replaying = false;
          unseen = false;
        }
        return;
      }
      case 'motion':
        await onMotion(e.activity, e.ts);
        return;
      case 'end':
        // A drive already past its automatic end (no row or tick came since) ends as that end would.
        if (status === 'recording' && !(await endIfDue(e.ts))) await finalize((open) => closeEnd(open, e.ts, e.cause));
        return;
      case 'cancel':
        if (status === 'recording') await cancel();
        return;
      case 'release':
        if (status === 'recording') await release();
        return;
      case 'tick':
        if (status === 'recording' && !(await endIfDue(e.ts)) && !(await checkArrived(e.ts)) && !(await checkFoot(e.ts)) && !(await checkParked(e.ts))) await checkCarGone(e.ts);
        return;
    }
  }

  async function handle(e: EngineEvent): Promise<void> {
    try {
      await reduce(e);
    } finally {
      notify();
    }
  }

  /** The tail of the dispatch chain. A rejected dispatch must not poison the ones behind it. */
  let queue: Promise<void> = Promise.resolve();

  return {
    dispatch(e) {
      const run = queue.then(() => handle(e));
      queue = run.then(noop, noop);
      return run;
    },
    snapshot,
    session: () => (session === null ? null : snapshotSession(session)),
    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    speed(fix) {
      if (status !== 'recording') return;
      const next = displayFix(shown, fix);
      if (next === shown) return;
      shown = next;
      touch();
      notify();
    },
  };
}
