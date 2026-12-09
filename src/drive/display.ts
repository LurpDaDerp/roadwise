// The background driving display (modes plan §3.10): `DriveSense.setDriveDisplay` reaches the
// Android drive notification (Android's Live Activity, ruling 6) and, on iOS, a running Live
// Activity; `LiveDrive.start`/`end` bound the activity's life to the drive. Both surfaces show the
// drive time, the speed limit and how far over it the car is, the weather line and "Not driving?",
// never the speed itself:
// - the drive time is a timer the system draws from the drive's start (`startedAt`: SwiftUI's
//   timer text, Android's chronometer), so it ticks every second without a single update;
// - the limit's colour is a step (`limitLevel`, 0 to 3, `limitLevel.ts`), not a continuous tint,
//   so it changes only when the step changes.
// So an update goes out only when something shown changes: the limit, its step, the weather, the
// hint, the sky; and an unchanged state again every 60 s, so a long stop never leaves either
// stale (each shows its stale form after 2 min without an update). The speed the host passes is
// not shown (it goes out as null), and moves nothing here. This adapter tolerates either module
// being absent (a missing display must never affect a drive).
//
// The pace. iOS meters a Live Activity's updates (an app's own updates from the background are
// throttled by "priority and budget"; Apple publishes no number, and frequent ones are supported
// only by push) and stops applying them for a while when they come faster than it allows; Android
// takes the same pace for its notification (battery). The pace is an allowance (a token bucket):
// `LIVE_BURST` (3) updates at once, one more each `LIVE_REFILL_MS` (10 s), never two within
// `LIVE_MIN_INTERVAL_MS` (1 s). A drive's changes come rarely and alone (a new limit about once a
// minute or two, a step when the speed crosses a line), so nearly every change goes out the second
// it happens; a burst (speeding up through amber, orange and red) goes out at once too, and only
// past three in quick succession do the rest wait for the allowance (the newest state then). That
// holds a drive to at most 6 updates a minute in the worst case and about 1 in the usual one,
// against the 12 or more a minute a live speed took.
//
// iOS: a change that comes before it may go is held and goes out when its time is up (one timer,
// armed only while something new waits), with the newest state then; Android's held change goes out
// with the first `update` past its time (its JS timers are paused behind, and a row comes every
// second). `refresh` sends at once, outside the allowance (the weather line, the "Not driving?" hint
// running out). The drive's first known limit goes out at once. Every state goes out wearing the
// app's current sky (`displayLook.ts`). iOS only: an update handed over is not taken as shown: a
// changed state that went out is sent once more `LIVE_CONFIRM_MS` (10 s) later if nothing changed
// since and the allowance has room (one iOS skipped does not stay on screen), and from then on every
// 60 s like any unchanged state. Android's notification manager applies every post, so there it is
// every 60 s only.
//
// iOS, RoadWise in front (`setFront`): nobody sees the Live Activity then (iOS keeps an app's own
// activity out of the Dynamic Island while the app is in use, and the lock screen isn't showing),
// and every update spends the budget iOS meters a Live Activity's updates against. In front it takes
// only the minute keepalive (its stale date never runs out); the moment RoadWise goes behind (the
// lock button, another app, the notification shade) the newest state goes out at once, and from then
// on at the pace above. RoadWise in front is iOS's alone: Android's notification shows in the shade
// pulled down over RoadWise, which RoadWise cannot tell from being in front, so it keeps the pace in
// front too.
//
// iOS: `start` starts a local activity, or adopts one already running (a push-started one); it is
// called as a drive opens with RoadWise in front and again on every return to the front while it
// records. With RoadWise behind, the host asks the server for a push-to-start instead
// (`isRunning` says whether one runs). Android: the capture's notification shows every key the Live
// Activity does, and native posts only what changed and turns it stale itself.
import type { DriveDisplayState } from '@drive-sense';
import type { LiveDriveApi, LiveDriveState } from '@live-drive';

import { displayLook, type DisplayLook } from './displayLook';
import { createLimitLevelTracker } from './limitLevel';

export type { DriveDisplayState };

export interface DriveDisplay {
  /** `excess`: the speed over the limit the sign shows, in tolerances (`speedingExcess`); null: none known. */
  start(state: DriveDisplayState, excess?: number | null): void;
  /** `excess` as for `start`: the limit's colour step follows it (`limitLevel.ts`). */
  update(state: DriveDisplayState, excess?: number | null): void;
  /**
   * Send `state` now, whatever the allowance (an unchanged state is not sent again); `excess` as for
   * `update`, the last one kept when left out.
   */
  refresh?(state: DriveDisplayState, excess?: number | null): void;
  end(): void;
  /** iOS: a Live Activity is running (a pushed or local one); false where none can run. */
  isRunning?(): Promise<boolean>;
  /**
   * iOS: RoadWise is in front (AppState `active`) or not. In front the Live Activity takes only the
   * minute keepalive; going behind sends the newest state at once. Ignored on Android.
   */
  setFront?(front: boolean): void;
}

/** The two native sinks, as far as they exist. */
export interface DisplaySinks {
  setDriveDisplay?: (state: DriveDisplayState) => Promise<unknown> | unknown;
  liveDrive?: Pick<LiveDriveApi, 'start' | 'end'> & Partial<Pick<LiveDriveApi, 'isRunning'>>;
}

/** Two updates never go out closer together than this. */
export const LIVE_MIN_INTERVAL_MS = 1000;
/** The allowance: this many updates may go out at once... */
export const LIVE_BURST = 3;
/** ...and it grows back by one this often (at most 6 a minute sustained). */
export const LIVE_REFILL_MS = 10_000;
/**
 * iOS: a changed state that went out is sent once more this long after, if nothing changed since
 * and the allowance has room (an update iOS skipped does not stay on screen until the keepalive).
 */
export const LIVE_CONFIRM_MS = 10_000;
/** An unchanged display is re-sent this often (one update a minute at a stop). */
export const DISPLAY_KEEPALIVE_MS = 60_000;

/**
 * Nothing the Live Activity (or Android's notification) shows differs: the limit, the unit, the
 * limit's step, the drive's start, the hint, the weather, the sky, the end. The speed, its tint, the
 * points and the stopped flag show nowhere.
 */
const sameLive = (a: DriveDisplayState | null, b: DriveDisplayState): boolean =>
  a !== null &&
  a.limit === b.limit &&
  a.unit === b.unit &&
  (a.limitLevel ?? 0) === (b.limitLevel ?? 0) &&
  (a.startedAt ?? null) === (b.startedAt ?? null) &&
  (a.ended ?? false) === (b.ended ?? false) &&
  (a.notDrivingAvailable ?? false) === (b.notDrivingAvailable ?? false) &&
  (a.weatherKind ?? null) === (b.weatherKind ?? null) &&
  (a.weatherText ?? null) === (b.weatherText ?? null) &&
  (a.skyTop ?? null) === (b.skyTop ?? null) &&
  (a.skyMid ?? null) === (b.skyMid ?? null) &&
  (a.skyLow ?? null) === (b.skyLow ?? null) &&
  (a.accent ?? null) === (b.accent ?? null);

/** The Live Activity's content (`LiveDriveAttributes.ContentState`): no points, no stopped flag. */
export const toLive = (s: DriveDisplayState): LiveDriveState => ({
  speed: s.speed,
  limit: s.limit,
  unit: s.unit,
  speedTint: s.speedTint ?? null,
  speeding: s.speeding ?? false,
  notDrivingAvailable: s.notDrivingAvailable ?? false,
  weatherKind: s.weatherKind ?? null,
  weatherText: s.weatherText ?? null,
  skyTop: s.skyTop ?? null,
  skyMid: s.skyMid ?? null,
  skyLow: s.skyLow ?? null,
  accent: s.accent ?? null,
  limitLevel: s.limitLevel ?? 0,
  startedAt: s.startedAt ?? null,
});

/**
 * `state` in the given look (null for all four without one). The hint and the weather line always
 * go out, as values or null (native's display contract).
 */
const wearing = (state: DriveDisplayState, look: DisplayLook | null): DriveDisplayState => ({
  ...state,
  notDrivingAvailable: state.notDrivingAvailable ?? false,
  weatherKind: state.weatherKind ?? null,
  weatherText: state.weatherText ?? null,
  skyTop: look?.skyTop ?? null,
  skyMid: look?.skyMid ?? null,
  skyLow: look?.skyLow ?? null,
  accent: look?.accent ?? null,
});

const call = (fn: (() => Promise<unknown> | unknown) | null, onError?: (e: unknown) => void): void => {
  if (fn === null) return;
  try {
    const out = fn();
    if (out instanceof Promise) out.catch((e: unknown) => onError?.(e));
  } catch (e) {
    onError?.(e);
  }
};

export function createDriveDisplay(
  sinks: DisplaySinks,
  deps: {
    now: () => number;
    platform: 'ios' | 'android' | string;
    onError?: (e: unknown) => void;
    /** The sky to wear (default: the app's, from `displayLook.ts`). */
    look?: () => DisplayLook | null;
    /** Runs `fn` once after `ms` (iOS's held change); returns the cancel. Default: `setTimeout`. */
    later?: (fn: () => void, ms: number) => () => void;
  }
): DriveDisplay {
  const ios = deps.platform === 'ios';
  const look = deps.look ?? displayLook;
  const eq = sameLive;
  const set = typeof sinks.setDriveDisplay === 'function' ? sinks.setDriveDisplay : null;
  const live = sinks.liveDrive && typeof sinks.liveDrive.start === 'function' && typeof sinks.liveDrive.end === 'function' ? sinks.liveDrive : null;
  const level = createLimitLevelTracker();
  let last: DriveDisplayState | null = null;
  let lastAt = Number.NEGATIVE_INFINITY;
  /** The allowance (`LIVE_BURST` at most) and when it was last brought up to date. */
  let tokens = LIVE_BURST;
  let tokensAt = Number.NEGATIVE_INFINITY;
  /** iOS: false while `last` went out as a change and has not gone out again (it is owed its re-send). */
  let confirmed = true;
  /** The drive's unit, from its start call, for an end before any update went out. */
  let unit: DriveDisplayState['unit'] = 'mph';
  /** This drive's display has shown a limit: the first goes out at once, whatever the allowance. */
  let limitShown = false;
  /** The newest excess the host gave (`refresh` without one keeps it). */
  let excessNow: number | null = null;
  /** iOS: the newest state the allowance holds back (as the host gave it), the timer that sends it, and when. */
  let held: DriveDisplayState | null = null;
  let cancelHeld: (() => void) | null = null;
  let heldDue = 0;
  /** iOS: RoadWise is in front (`setFront`), and the drive's newest state as the host gave it. */
  let front = false;
  let newest: DriveDisplayState | null = null;
  const later =
    deps.later ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      return () => clearTimeout(t);
    });

  function dropHeld(): void {
    cancelHeld?.();
    cancelHeld = null;
    held = null;
  }

  function refill(now: number): void {
    if (tokensAt === Number.NEGATIVE_INFINITY) tokens = LIVE_BURST;
    else tokens = Math.min(LIVE_BURST, tokens + Math.max(0, now - tokensAt) / LIVE_REFILL_MS);
    tokensAt = now;
  }

  /** When the allowance next has room for an update (now, if it has). */
  function roomAt(now: number): number {
    refill(now);
    return tokens >= 1 ? now : now + (1 - tokens) * LIVE_REFILL_MS;
  }

  /** When a change may go out: a second after the last update, and once the allowance has room. */
  function dueAt(now: number): number {
    return Math.max(lastAt + LIVE_MIN_INTERVAL_MS, roomAt(now));
  }

  /**
   * `state` as the surfaces take it at `now`: the limit's step for `excess`, the speed and its tint
   * left out (shown nowhere), in the current sky.
   */
  function shape(state: DriveDisplayState, excess: number | null, now: number): DriveDisplayState {
    const step = level.next(excess, state.limit, now);
    return wearing({ ...state, speed: null, speedTint: null, speeding: step > 0, limitLevel: step, startedAt: state.startedAt ?? null }, look());
  }

  /**
   * True when `state` went out. An unchanged state goes out again at the keepalive; on iOS the
   * first time after it went out as a change, `LIVE_CONFIRM_MS` after that if the allowance has room.
   */
  function send(state: DriveDisplayState, force: boolean): boolean {
    const now = deps.now();
    const first = !limitShown && state.limit !== null;
    const again = eq(last, state);
    if (!force && !first) {
      if (again) {
        const since = now - lastAt;
        const repeat = ios && !confirmed ? LIVE_CONFIRM_MS : DISPLAY_KEEPALIVE_MS;
        if (since < repeat) return false;
        // The re-send waits for room; the keepalive never does.
        if (since < DISPLAY_KEEPALIVE_MS && roomAt(now) > now) return false;
      } else if (now < dueAt(now)) {
        return false;
      }
    }
    // Whatever waited is older than this.
    dropHeld();
    confirmed = again;
    last = state;
    lastAt = now;
    refill(now);
    tokens = Math.max(0, tokens - 1);
    if (state.limit !== null) limitShown = true;
    call(set === null ? null : () => set(state), deps.onError);
    return true;
  }

  /**
   * iOS: `state` came before it may go out. It is held (the newest wins) and sent when its time is
   * up, if it still shows something new then. One that shows nothing new drops what waited.
   */
  function hold(state: DriveDisplayState, shown: DriveDisplayState, now: number): void {
    if (eq(last, shown)) {
      dropHeld();
      return;
    }
    held = state;
    const due = dueAt(now);
    if (cancelHeld !== null && heldDue <= due) return;
    cancelHeld?.();
    heldDue = due;
    cancelHeld = later(
      () => {
        cancelHeld = null;
        const h = held;
        held = null;
        if (h !== null) sendNow(h);
      },
      Math.max(0, due - now)
    );
  }

  /** `state` through the allowance. iOS in front: only the keepalive, whatever changed (nothing is held). */
  function sendNow(state: DriveDisplayState): void {
    const now = deps.now();
    const shown = shape(state, excessNow, now);
    if (ios && front) {
      dropHeld();
      if (now - lastAt >= DISPLAY_KEEPALIVE_MS) send(shown, true);
      return;
    }
    if (send(shown, false) || !ios) return;
    hold(state, shown, now);
  }

  function reset(): void {
    dropHeld();
    level.reset();
    last = null;
    lastAt = Number.NEGATIVE_INFINITY;
    tokens = LIVE_BURST;
    tokensAt = Number.NEGATIVE_INFINITY;
    confirmed = true;
    limitShown = false;
    excessNow = null;
  }

  return {
    start(state, excess) {
      reset();
      excessNow = excess ?? null;
      unit = state.unit;
      if (ios) newest = state;
      const worn = shape(state, excessNow, deps.now());
      // iOS: starts the activity, or adopts the one running (pushed, or started earlier); false is fine.
      if (ios) call(live === null ? null : () => live.start(toLive(worn)), deps.onError);
      send(worn, true);
    },
    update(state, excess) {
      excessNow = excess ?? null;
      if (ios) newest = state;
      sendNow(state);
    },
    refresh(state, excess) {
      if (excess !== undefined) excessNow = excess;
      if (ios) newest = state;
      // In front it goes out on going behind (or with the keepalive).
      if (ios && front) return;
      const s = shape(state, excessNow, deps.now());
      if (eq(last, s)) return;
      send(s, true);
    },
    setFront(f) {
      if (!ios || f === front) return;
      front = f;
      if (f) {
        dropHeld();
        return;
      }
      // Behind: the lock screen and the island show the activity from now on.
      if (newest === null) return;
      const s = shape(newest, excessNow, deps.now());
      if (!eq(last, s)) send(s, true);
    },
    end() {
      // Exactly one end path: iOS ends the Live Activity through `LiveDrive.end()` (a `setDriveDisplay`
      // with `ended` would end it a second time through the bridge); Android's notification takes
      // its final state from the display call.
      if (ios && live !== null) {
        call(() => live.end(), deps.onError);
      } else {
        const final = last ?? { speed: null, limit: null, unit, points: null, pointsDelta: null, stopped: true };
        const ended: DriveDisplayState = { ...wearing(final, look()), ended: true };
        call(set === null ? null : () => set(ended), deps.onError);
      }
      reset();
      newest = null;
    },
    async isRunning() {
      if (!ios || live === null || typeof live.isRunning !== 'function') return false;
      try {
        return (await live.isRunning()) === true;
      } catch (e) {
        deps.onError?.(e);
        return false;
      }
    },
  };
}

/** The device's sinks: drive-sense and live-drive as the app has them. */
export function nativeDisplaySinks(): DisplaySinks {
  /* eslint-disable @typescript-eslint/no-require-imports -- loaded on first use */
  const DriveSense = (require('@drive-sense') as typeof import('@drive-sense')).default;
  const LiveDrive = (require('@live-drive') as typeof import('@live-drive')).default;
  /* eslint-enable @typescript-eslint/no-require-imports */
  return { setDriveDisplay: (state) => DriveSense.setDriveDisplay(state), liveDrive: LiveDrive };
}
