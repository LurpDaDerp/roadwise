// The phone side of the DashPal link (plan §3.3–3.7, §7.3): pure TypeScript, time injected, driven
// by events. Nothing here touches Bluetooth: the transport hands it bytes and connection changes,
// and it hands back frames to write.
//
// `tick(now)` runs on every live drive row, every inbound frame, its own wake (`wake`, at the next
// thing due) and a 1 s timer while the app is in the foreground with the link up (Android pauses JS
// timers in the background unless a headless task runs; rows keep arriving during a drive). Each
// tick: STATE when due, ACKs batched ≤ 200 ms, TIME_PINGs due, RESUME when due, the HELLO retry.
//
// The dashcam's own buzzer plays every DashPal alert; the phone plays and shows none. Every STATE
// says so to a dashcam on any firmware: `can_play` 0 and `buzzer_too` 1 (BLE_PROTOCOL §3.2). An
// ALERT, ALERT_STOP or ALERT_FALLBACK (only an older firmware sends them) is decoded and dropped:
// no sound, no banner, no reply. It still counts as a frame from the dashcam for the liveness rules.
//
// STATE cadence. Active (RoadWise in front, a drive open or recording, or a re-aim's picture):
// STATE when ≥ 900 ms since the last one (≥ 450 ms while the picture streams). With JS timers
// paused (`timersPaused`), every drive row sends STATE
// unless one went out in the last 300 ms (the row's timer pump or a dashcam frame just sent it): an
// Android row closes up to 1.5 s after its second, so rows come up to about 2.5 s apart, and the
// 900 ms gate could stretch the gap past the 3 s TTL. Quiet (otherwise): STATE only when its flags
// change, plus the first one after RESUME, so a phone in range in the background is not woken every
// 2 s by the dashcam's STATUS answering its STATE.
//
// Connection sequence after the transport subscribed to TX (§3.3): COMMAND 7 hello → HELLO →
// TIME_PING ×3 (100 ms apart) → RESUME after the 3 echoes or 500 ms → STATE as above, TIME_PING ×3
// again every 10 min.
//
// Events (§3.6): persisted (INSERT OR IGNORE, a fresh v4 id) before they are acknowledged; the ACK
// and RESUME cursor is the lowest seq at or above the boot's floor not yet stored. An event that
// arrives while no drive is open is still stored (the cursor needs every seq) but marked ignored,
// as the frame arrives: only a drive that opens later with its start traced back before the event
// (an automatic drive at its confirmation) claims it (`facts.ts`). A HELLO whose
// boot id the phone knows but whose next_seq is below what it stored is a different boot (a new
// local generation). Inbound HELLO and EVENT frames are processed on one serial chain, so an event is
// never stored before its boot is known. The boot's best clock offset (the lowest round trip ever,
// also from the stored row) dates events.
import { knownSpeed } from '@/core/detectors/common';
import type { FeatureRow } from '@/core/engine/types';

import { SYNCED_WITHIN_MS } from './episodes';
import type { PairedDashcam } from './keys';
import {
  COMMAND,
  DASHCAM_STATE,
  decodeTx,
  encodeRx,
  eventName,
  LOCAL_MIN_UNKNOWN,
  STATE_FLAG,
  STATE_TTL_DS,
  STATUS_FLAG,
  type AimFrame,
  type DashcamEventFrame,
  type DashcamInfo,
  type Hello,
  type RxFrame,
  type Status,
  type ViewStateFrame,
} from './protocol';
import { BOOT_GENERATION, type DashcamStore } from './store';

// ——— timing (plan §3.3, §3.5, §3.7, §7.3) ———

export const STATE_EVERY_MS = 900;
/**
 * With JS timers paused, a row sends STATE unless one went out this recently: the row's own timer
 * pump (the wake) or a dashcam frame may have sent it a moment before, and a row sends one STATE at
 * most. 0.3 s plus the longest row gap (about 2.5 s) stays inside the 3 s TTL.
 */
export const ROW_STATE_FLOOR_MS = 300;
/**
 * While this link's aiming stream runs (a re-aim): STATE at least this often, ahead of queued writes.
 * The dashcam stops a stream whose phone has sent no STATE within its 3 s TTL, and the picture keeps
 * the JS thread busy, so the cadence leaves more than 2.5 s for a late timer.
 */
export const STATE_EVERY_AIM_MS = 450;
export const ACK_BATCH_MS = 200;
export const PING_GAP_MS = 100;
export const PINGS_PER_SYNC = 3;
export const RESUME_AFTER_MS = 500;
export const RESYNC_EVERY_MS = 10 * 60_000;
/** A HELLO arriving later than this after its request gives no offset sample. */
export const HELLO_OFFSET_MAX_MS = 1000;
/** No HELLO this long after COMMAND 7: ask again. */
export const HELLO_RETRY_MS = 2000;
/**
 * No HELLO this long after the first COMMAND 7 of a session (five asks): the connection is dead
 * above the radio (the supervision timeout never fires while the radio still answers). The link
 * asks the transport to connect again (`onDead`).
 */
export const HELLO_GIVE_UP_MS = 10_000;
/**
 * No frame at all this long after a STATE went out: dead too. The dashcam answers every link whose
 * STATE is under 10 s old with a STATUS at least every 2 s (BLE_PROTOCOL §3.1; firmware 4.0 confirmed
 * there is no heartbeat otherwise), so 8 s is four missed answers. Counted only from a STATE written
 * after the last frame, so a quiet link (a STATE only on a change of flags, no frame for minutes)
 * never reads as silence.
 */
export const LINK_SILENT_MS = 8000;
/** A store write failed: RESUME again after this long (the dashcam replays only on RESUME). */
export const RESYNC_AFTER_FAILURE_MS = 5000;
/** STATUS older than this does not count toward coverage. */
export const STATUS_FRESH_MS = 5000;
/** The phone sets speed_valid only from a drive row at most this old … */
export const ROW_FRESH_MS = 2000;
/** … whose speed accuracy is at most this (m/s). */
export const SPEED_ACC_MAX_MPS = 2;
/** Coverage counts a row as moving at or above this (5 mph). */
export const MOVING_MPS = 5 * 0.44704;
/** At drive end, wait this long at most for the phone to catch up to the dashcam. */
export const CATCH_UP_MS = 3000;

export type BluetoothState = 'unknown' | 'resetting' | 'unsupported' | 'unauthorized' | 'off' | 'on' | 'turning_on' | 'turning_off';

/**
 * `needs_repair`: the dashcam says it does not know this phone, or does not speak link v3 (a soft
 * repair: the transport keeps retrying). `unverified`: the device at the paired address failed to
 * prove it is the DashPal three times in a row (retried too). Neither can be proven to come from
 * the real DashPal, so neither stops the phone; one verified session clears both.
 */
export type Lifecycle = 'unpaired' | 'idle' | 'unauthorized' | 'bluetooth_off' | 'connecting' | 'connected' | 'needs_repair' | 'unverified';

/**
 * `unknown_phone`: R_UNKNOWN_PHONE (forgotten, wiped, evicted, reflashed); `downgrade`: INFO below
 * link v3 (the firmware is older); `update_app`: INFO above link v3 (this app is older).
 */
export type RepairCause = 'unknown_phone' | 'downgrade' | 'update_app';

/** What the phone is doing, read live each tick. */
export interface LinkContext {
  /** a drive is recording (host status `recording`): STATE's `drive_active` (the dashcam monitors only then) */
  recording: boolean;
  /**
   * a drive is open: from the Start Drive tap until its finalize has finished (host status
   * `recording` or `finalizing`, not a dry run), so the drive-end catch-up still counts as in the
   * drive. An event arriving otherwise is stored as ignored.
   */
  driveOpen: boolean;
  /** the app is in the foreground (the STATE cadence) */
  foreground: boolean;
}

export interface LinkStatus {
  state: number;
  flags: number;
  fpsX10: number;
  tempC: number;
  bondCount: number;
  /** `aim_level` (0 to 3); absent from an older firmware's 11-byte STATUS */
  aimLevel?: number;
  /** phone receipt time */
  at: number;
}

export interface LinkSnapshot {
  lifecycle: Lifecycle;
  paired: PairedDashcam | null;
  repairCause: RepairCause | null;
  /** the last STATUS of this connection; null when not connected */
  status: LinkStatus | null;
  /** the phone holds every event the dashcam announced (connected and resumed) */
  synced: boolean;
  firmware: string | null;
  /** `ignored`: events stored as ignored (they arrived with no drive open); also in `stored` */
  counters: { badFrames: number; stored: number; ignored: number; duplicates: number; orphanEvents: number; storeErrors: number };
}

export interface LinkDeps {
  now(): number;
  store: Pick<DashcamStore, 'latestBoot' | 'ensureBoot' | 'offerOffset' | 'insertEvent' | 'cursor' | 'addCoverage'>;
  /** a fresh lowercase v4 uuid */
  newId(): string;
  /** Write one RX frame; `urgent` goes before anything queued. Rejects when not written. */
  write(bytes: number[], opts: { withResponse: boolean; urgent?: boolean }): Promise<void>;
  context(): LinkContext;
  /** minutes since local midnight (0–1439) */
  localMinute(now: number): number;
  /** Ask for a tick at (or after) `at`; null: nothing due. Best effort: rows and frames tick too. */
  wake?(at: number | null): void;
  /** Sleep `ms` (the drive-end catch-up wait). */
  delay(ms: number): Promise<void>;
  /**
   * JS timers do not fire now (Android in the background: the host pauses them unless a headless
   * task runs). The drive-end wait then does not wait at all, since a sleep might never end.
   */
  timersPaused?(): boolean;
  onChange?(): void;
  onPaired?(bondCount: number): void;
  onError?(e: unknown, ctx: string): void;
  /** The connection is up but dead (`HELLO_GIVE_UP_MS`, `LINK_SILENT_MS`): drop it and connect again. Once per session. */
  onDead?(why: string): void;
}

interface Session {
  dashcamId: string;
  info: DashcamInfo;
  upAt: number;
  /** when the last COMMAND 7 / RESUME went out (a HELLO answers it) */
  helloRequestAt: number | null;
  helloRetryAt: number | null;
  /** the first COMMAND 7 of this session no HELLO has answered yet (the give-up counts from it) */
  helloSince: number | null;
  /** the first STATE sent after the last frame (no frame since: the silence counts from it) */
  unansweredSince: number | null;
  /** `onDead` was asked for this session */
  deadAsked: boolean;
  phase: 'hello' | 'syncing' | 'resumed';
  wireBoot: number | null;
  bootKey: number | null;
  /** the boot row is known (cursor and floor loaded) */
  bootReady: boolean;
  floor: number;
  cursor: number;
  /** the highest seq + 1 the dashcam has announced this boot */
  announcedNext: number;
  /** best clock offset (epoch − uptime) of this boot, in memory (event dating; may come from the stored row) */
  offsetMs: number | null;
  rttMs: number | null;
  pings: Map<number, number>;
  pingAt: number[];
  echoes: number;
  resumeDueAt: number | null;
  resyncAt: number | null;
  nextSyncAt: number;
  lastStateAt: number | null;
  /** the flags of the last STATE sent (the quiet cadence sends on a change) */
  lastStateFlags: number | null;
  lastFrameAt: number;
  ackDueAt: number | null;
  /** the cursor last sent in an ACK or STATE */
  ackSent: number;
  status: LinkStatus | null;
}

export interface DashcamLink {
  // transport side
  setBluetooth(state: BluetoothState): void;
  connecting(): void;
  /** INFO was read. True: go on (the session, then `linkUp`); false: another DashPal than the paired one (dropped, retried). */
  infoRead(info: DashcamInfo): boolean;
  linkUp(info: DashcamInfo): void;
  linkDown(): void;
  /**
   * The dashcam tables were emptied under a live connection (a sign-out or account wipe): forget
   * the boot, cursor and offset and handshake again on the same connection, so the boot row comes
   * back and RESUME replays from the floor. The last STATUS stays.
   */
  restart(): void;
  needsRepair(cause: RepairCause): void;
  /** Three failed verifications in a row (the transport keeps retrying). */
  unverified(): void;
  frame(bytes: ArrayLike<number>): void;
  // app side
  setPaired(paired: PairedDashcam | null): void;
  tick(now?: number): void;
  /**
   * One drive row (host row hook): the context for STATE, a tick, and this row's coverage (written
   * to the drive; returned so the caller can keep the drive's totals). Null: nothing counted (no
   * dashcam paired, not recording, a dry run, a replay it cannot vouch for). `replay`: a journal row
   * taken in again, the past: it never reaches STATE (its speed is not the car's now) nor the sync
   * stamp, and it counts toward the coverage only when the link has been up with the dashcam watching
   * from at or before the row's second until now, unbroken (`watchingSince`): the traced-back start
   * of an automatic drive taken in at its confirmation, a gap filled a moment later. A backlog from
   * before a relaunch, or a drive taken in after it ended, counts nothing.
   */
  row(row: FeatureRow, drive: { clientTripId: string | null; recording: boolean; dryRun: boolean; replay?: boolean }): { moving: boolean; covered: boolean } | null;
  /**
   * Drive end: wait ≤ 3 s for the phone to catch up, then stamp the sync time on the drive, only when
   * its last live row is at most `SYNCED_WITHIN_MS` old (a drive taken in from its journal later, or
   * one whose rows stopped long ago, is not caught up at its end by a sync now).
   */
  beforeFinalize(clientTripId: string, opts?: { dryRun?: boolean }): Promise<void>;
  /** `withResponse` false: a write without response (the aiming picture's acknowledgements, COMMAND 11). */
  /** `urgent`: ahead of queued writes (the aiming picture's acknowledgements). */
  command(op: number, arg?: number, opts?: { withResponse?: boolean; urgent?: boolean }): Promise<boolean>;
  /** The aiming stream's AIM and VIEW_STATE frames on this link (a paired phone's re-aim): until the returned function. */
  onViewFrames(fn: (f: AimFrame | ViewStateFrame) => void): () => void;
  /** The aiming stream on this link runs (a re-aim) or not: STATE every `STATE_EVERY_AIM_MS`, ahead of queued writes, while it runs. */
  setAimStream(on: boolean): void;
  snapshot(): LinkSnapshot;
  subscribe(fn: (s: LinkSnapshot) => void): () => void;
  nextWakeAt(): number | null;
  /** Resolves once the persistence chain has drained (tests, drive end). */
  settled(): Promise<void>;
  dispose(): void;
}

const u16 = (n: number): number => ((n % 0x10000) + 0x10000) % 0x10000;

export function createDashcamLink(deps: LinkDeps): DashcamLink {
  const { store } = deps;
  let paired: PairedDashcam | null = null;
  let bt: BluetoothState = 'unknown';
  let connectingNow = false;
  let repairCause: RepairCause | null = null;
  let unverifiedNow = false;
  let session: Session | null = null;
  let firmware: string | null = null;
  let disposed = false;
  let pingSeq = 0;
  const counters = { badFrames: 0, stored: 0, ignored: 0, duplicates: 0, orphanEvents: 0, storeErrors: 0 };
  const listeners = new Set<(s: LinkSnapshot) => void>();
  /** the aiming stream's frames on this link (a re-aim: `onViewFrames`) */
  const viewListeners = new Set<(f: AimFrame | ViewStateFrame) => void>();
  /** this link's aiming stream runs (`setAimStream`) */
  let aimStream = false;
  /** the latest live drive row and when it arrived (a replayed row never) */
  let lastRow: { row: FeatureRow; at: number } | null = null;
  /** the drive the latest live recording row belonged to, and when it arrived */
  let lastLive: { clientTripId: string; at: number } | null = null;
  /**
   * Since when the link has been up with the dashcam watching on this phone's primary link (each
   * STATUS fresh, calibrating or monitoring, a live face, primary), unbroken; null when it is not.
   * Any drop, a STATUS that says otherwise or one more than `STATUS_FRESH_MS` after the last ends it.
   */
  let watchingSince: number | null = null;
  /** serial chain for HELLO/EVENT persistence */
  let chain: Promise<void> = Promise.resolve();
  /** serial chain for coverage writes (one per row) */
  let coverageChain: Promise<void> = Promise.resolve();
  let lastSnapshot: LinkSnapshot | null = null;
  /** the drive-end wait's sleeps, woken early by any tick or change */
  let napping: (() => void)[] = [];

  function wakeNappers(): void {
    if (napping.length === 0) return;
    const ws = napping;
    napping = [];
    for (const w of ws) w();
  }

  /** Sleep ≤ `ms`, ending early on any tick (a frame, a row, a foreground change) or link change. */
  const nap = (ms: number): Promise<void> => Promise.race([deps.delay(ms), new Promise<void>((resolve) => napping.push(resolve))]);

  function report(e: unknown, ctx: string): void {
    try {
      deps.onError?.(e, ctx);
    } catch {
      // nobody left to tell
    }
  }

  function lifecycle(): Lifecycle {
    if (!paired) return 'unpaired';
    if (bt === 'unauthorized') return 'unauthorized';
    if (session) return 'connected';
    if (repairCause) return 'needs_repair';
    if (unverifiedNow) return 'unverified';
    if (bt === 'off' || bt === 'turning_off' || bt === 'unsupported') return 'bluetooth_off';
    if (connectingNow) return 'connecting';
    return 'idle';
  }

  function synced(): boolean {
    const s = session;
    return s !== null && s.phase === 'resumed' && s.bootReady && s.cursor >= s.announcedNext;
  }

  function snapshot(): LinkSnapshot {
    return {
      lifecycle: lifecycle(),
      paired,
      repairCause,
      status: session?.status ?? null,
      synced: synced(),
      firmware,
      counters: { ...counters },
    };
  }

  function changed(): void {
    wakeNappers();
    const next = snapshot();
    const prev = lastSnapshot;
    lastSnapshot = next;
    if (prev && JSON.stringify(prev) === JSON.stringify(next)) return;
    try {
      deps.onChange?.();
    } catch (e) {
      report(e, 'onChange');
    }
    for (const fn of [...listeners]) {
      try {
        fn(next);
      } catch (e) {
        report(e, 'subscriber');
      }
    }
  }

  function send(frame: RxFrame, opts: { withResponse: boolean; urgent?: boolean }): Promise<boolean> {
    return deps.write(encodeRx(frame), opts).then(
      () => true,
      (e: unknown) => {
        report(e, `write ${frame.type}`);
        return false;
      }
    );
  }

  // ——— STATE (§3.2) ———

  /** STATE every 900 ms rather than on a change only (see the header). */
  function isActive(): boolean {
    try {
      const c = deps.context();
      return aimStream || c.foreground || c.driveOpen || c.recording;
    } catch (e) {
      report(e, 'context');
      return true;
    }
  }

  /** The active STATE cadence: shorter while the aiming stream runs. */
  function stateEvery(): number {
    return aimStream ? STATE_EVERY_AIM_MS : STATE_EVERY_MS;
  }

  function stateFrame(now: number, s: Session): Extract<RxFrame, { type: 'STATE' }> {
    let c: LinkContext | null = null;
    try {
      c = deps.context();
    } catch (e) {
      report(e, 'context');
    }
    // The buzzer plays every alert: `can_play` never set, `buzzer_too` always (BLE_PROTOCOL §3.2).
    let flags = STATE_FLAG.BUZZER_TOO;
    if (c?.recording) flags |= STATE_FLAG.DRIVE_ACTIVE;
    let speedCms = 0;
    const r = lastRow;
    if (c?.recording && r && now - r.at <= ROW_FRESH_MS && now >= r.at) {
      const mps = knownSpeed(r.row);
      const acc = r.row.speedAcc;
      if (mps !== null && Number.isFinite(acc) && acc >= 0 && acc <= SPEED_ACC_MAX_MPS) {
        flags |= STATE_FLAG.SPEED_VALID;
        speedCms = Math.min(0xffff, Math.round(mps * 100));
      }
    }
    let localMin = LOCAL_MIN_UNKNOWN;
    try {
      const m = deps.localMinute(now);
      if (Number.isInteger(m) && m >= 0 && m <= 1439) localMin = m;
    } catch (e) {
      report(e, 'localMinute');
    }
    return {
      type: 'STATE',
      flags,
      ttlDs: STATE_TTL_DS,
      speedCms,
      localMin,
      bootId: s.wireBoot ?? 0,
      ackSeq: s.bootReady ? s.cursor : 0,
    };
  }

  // ——— ticking ———

  function timersPaused(): boolean {
    try {
      return deps.timersPaused?.() ?? false;
    } catch (e) {
      report(e, 'timersPaused');
      return false;
    }
  }

  function tick(nowArg?: number): void {
    tickAt(nowArg ?? deps.now(), false);
  }

  /** One tick; `fromRow`: a drive row's, which sends STATE at once while timers are paused. */
  function tickAt(now: number, fromRow: boolean): void {
    wakeNappers();
    if (disposed) return;
    const s = session;
    if (s && quiet(s, now)) {
      // The transport dropped the dead connection (the session is gone): nothing more for it.
      armWake(now);
      return;
    }
    if (s) {
      // HELLO retry: COMMAND 7 got no answer.
      if (s.phase === 'hello' && s.helloRetryAt !== null && now >= s.helloRetryAt) requestHello(s, now);
      // TIME_PINGs due.
      while (s.pingAt.length > 0 && s.pingAt[0]! <= now) {
        s.pingAt.shift();
        sendPing(s, now);
      }
      // The 10-minute resync.
      if (s.phase === 'resumed' && now >= s.nextSyncAt && s.pingAt.length === 0) {
        s.nextSyncAt = now + RESYNC_EVERY_MS;
        schedulePings(s, now);
      }
      // RESUME after three echoes or 500 ms, once the boot is known.
      if (s.phase === 'syncing' && s.bootReady && s.resumeDueAt !== null && (s.echoes >= PINGS_PER_SYNC || now >= s.resumeDueAt)) {
        sendResume(s, now);
      }
      // A failed store write: ask the dashcam to replay from the cursor.
      if (s.phase === 'resumed' && s.resyncAt !== null && now >= s.resyncAt && s.bootReady) {
        s.resyncAt = null;
        sendResume(s, now);
      }
      // STATE once resumed (it carries the ACK too): active, every 900 ms (450 ms while a re-aim's
      // picture streams) and once per row while timers are paused; quiet, when its flags change. A drive starting or
      // ending (`drive_active`) sends it at once in both. The first one always.
      if (s.phase === 'resumed') {
        let frame: Extract<RxFrame, { type: 'STATE' }> | null = null;
        let due = s.lastStateAt === null;
        if (!due && s.lastStateAt !== null) {
          frame = stateFrame(now, s);
          const changes = s.lastStateFlags === null ? -1 : frame.flags ^ s.lastStateFlags;
          if (isActive()) {
            const every = stateEvery();
            due =
              (changes & STATE_FLAG.DRIVE_ACTIVE) !== 0 ||
              now - s.lastStateAt >= every ||
              now < s.lastStateAt ||
              (fromRow && now - s.lastStateAt >= ROW_STATE_FLOOR_MS && timersPaused());
          } else {
            due = changes !== 0;
          }
        }
        if (due) {
          frame ??= stateFrame(now, s);
          s.lastStateAt = now;
          s.lastStateFlags = frame.flags;
          if (s.bootReady) {
            s.ackSent = frame.ackSeq;
            if (s.ackSent >= s.cursor) s.ackDueAt = null;
          }
          // The silence counts from a STATE that went out (a failed write asks the dashcam nothing)
          // and no frame came after it: the dashcam answers within 2 s of any STATE.
          // Counted from the moment the write finished, not when it was queued: a STATE that waited
          // behind other ops still gets the dashcam's full 2 s.
          void send(frame, aimStream ? { withResponse: false, urgent: true } : { withResponse: false }).then((ok) => {
            if (ok && session === s && s.lastFrameAt < now) s.unansweredSince ??= deps.now();
          });
        }
      }
      // Batched ACK.
      if (s.ackDueAt !== null && now >= s.ackDueAt && s.bootReady && s.wireBoot !== null) {
        s.ackDueAt = null;
        if (s.cursor !== s.ackSent) {
          s.ackSent = s.cursor;
          void send({ type: 'ACK', bootId: s.wireBoot, ackSeq: s.cursor }, { withResponse: false });
        }
      }
    }
    armWake(now);
  }

  /**
   * The connection is up but dead (no HELLO for `HELLO_GIVE_UP_MS`, no frame for `LINK_SILENT_MS`
   * after a STATE): the transport is asked once to drop it and connect again. True when it did.
   */
  function quiet(s: Session, now: number): boolean {
    if (s.deadAsked) return false;
    const why =
      s.helloSince !== null && now - s.helloSince >= HELLO_GIVE_UP_MS
        ? 'no HELLO'
        : s.unansweredSince !== null && now - s.unansweredSince >= LINK_SILENT_MS
          ? 'no answer to STATE'
          : null;
    if (why === null) return false;
    s.deadAsked = true;
    report(new Error(why), 'link quiet');
    try {
      deps.onDead?.(why);
    } catch (e) {
      report(e, 'onDead');
    }
    return session !== s;
  }

  function nextWakeAt(): number | null {
    const s = session;
    const times: number[] = [];
    if (s && !s.deadAsked) {
      if (s.helloSince !== null) times.push(s.helloSince + HELLO_GIVE_UP_MS);
      if (s.unansweredSince !== null) times.push(s.unansweredSince + LINK_SILENT_MS);
    }
    if (s) {
      if (s.phase === 'hello' && s.helloRetryAt !== null) times.push(s.helloRetryAt);
      if (s.pingAt.length > 0) times.push(s.pingAt[0]!);
      // Only what `tick` can act on: RESUME, a resync and an ACK wait for the boot row (the hello
      // chain ticks once it is known). Waking for them earlier would re-arm a zero-delay timer for
      // as long as the database is slow.
      if (s.phase === 'syncing' && s.resumeDueAt !== null && s.bootReady) times.push(s.resumeDueAt);
      if (s.phase === 'resumed' && s.resyncAt !== null && s.bootReady) times.push(s.resyncAt);
      if (s.phase === 'resumed') {
        // Quiet: no STATE is ever due by time (a flags change comes with a tick of its own).
        if (s.lastStateAt === null || isActive()) times.push((s.lastStateAt ?? 0) + stateEvery());
        times.push(s.nextSyncAt);
      }
      if (s.ackDueAt !== null && s.bootReady && s.wireBoot !== null) times.push(s.ackDueAt);
    }
    return times.length === 0 ? null : Math.min(...times);
  }

  function armWake(now: number): void {
    if (!deps.wake) return;
    const at = nextWakeAt();
    try {
      deps.wake(at === null ? null : Math.max(at, now));
    } catch (e) {
      report(e, 'wake');
    }
  }

  // ——— handshake ———

  function requestHello(s: Session, now: number): void {
    s.helloSince ??= now;
    s.helloRequestAt = now;
    s.helloRetryAt = now + HELLO_RETRY_MS;
    void send({ type: 'COMMAND', op: COMMAND.HELLO, arg: 0 }, { withResponse: true });
  }

  function schedulePings(s: Session, now: number): void {
    s.pingAt = [];
    for (let i = 0; i < PINGS_PER_SYNC; i++) s.pingAt.push(now + i * PING_GAP_MS);
    while (s.pingAt.length > 0 && s.pingAt[0]! <= now) {
      s.pingAt.shift();
      sendPing(s, now);
    }
  }

  function sendPing(s: Session, now: number): void {
    pingSeq = u16(pingSeq + 1);
    const reqId = pingSeq;
    s.pings.set(reqId, now);
    // Bounded: a ping never answered is forgotten after a few more.
    if (s.pings.size > 16) {
      const oldest = s.pings.keys().next().value;
      if (oldest !== undefined) s.pings.delete(oldest);
    }
    void send({ type: 'TIME_PING', reqId, epochMs: now }, { withResponse: false });
  }

  function sendResume(s: Session, now: number): void {
    if (s.wireBoot === null) return;
    s.phase = 'resumed';
    s.resumeDueAt = null;
    s.helloRequestAt = now;
    s.nextSyncAt = now + RESYNC_EVERY_MS;
    const frame: RxFrame = { type: 'RESUME', bootId: s.wireBoot, nextSeq: s.cursor };
    void send(frame, { withResponse: true }).then((ok) => {
      // Not written: try again shortly (the dashcam withholds live events until a RESUME).
      if (!ok && session === s) s.resyncAt = deps.now() + PING_GAP_MS * 5;
    });
  }

  /** An offset sample (epoch − uptime) with its round trip: kept when it beats the best so far. */
  function offerOffset(s: Session, offsetMs: number, rttMs: number): void {
    if (s.rttMs === null || rttMs < s.rttMs) {
      s.offsetMs = offsetMs;
      s.rttMs = rttMs;
    }
    const bootKey = s.bootKey;
    const dashcamId = s.dashcamId;
    if (bootKey === null) return;
    enqueue(async () => {
      await store.offerOffset(dashcamId, bootKey, offsetMs, rttMs);
    }, 'offset');
  }

  function enqueue(fn: () => Promise<void>, what: string): void {
    chain = chain.then(fn).catch((e: unknown) => {
      counters.storeErrors += 1;
      report(e, what);
      const s = session;
      if (s && s.phase === 'resumed') s.resyncAt = deps.now() + RESYNC_AFTER_FAILURE_MS;
    });
  }

  function onHello(h: Hello, now: number): void {
    const s = session;
    if (!s) return;
    const sameBoot = s.wireBoot === h.bootId;
    if (s.wireBoot !== null && !sameBoot) {
      // A new boot while connected: the handshake starts over.
      s.phase = 'hello';
      s.bootKey = null;
      s.bootReady = false;
      s.offsetMs = null;
      s.rttMs = null;
      s.announcedNext = 0;
    }
    // An offset sample when the HELLO answers a request within 1 s. Its error can be the whole
    // round trip (`receive − uptime` carries all of the way back), a TIME_PING's at most half of
    // its round trip; samples are ranked by the round trip a ping with the same error bound would
    // have, so the HELLO's counts double and a ping over the same link replaces it.
    let sample: { offset: number; rtt: number } | null = null;
    if (s.helloRequestAt !== null && now - s.helloRequestAt <= HELLO_OFFSET_MAX_MS && now >= s.helloRequestAt) {
      sample = { offset: now - h.uptimeMs, rtt: 2 * (now - s.helloRequestAt) };
    }
    s.helloRequestAt = null;
    s.helloRetryAt = null;

    if (sameBoot && s.phase !== 'hello') {
      // The answer to our RESUME (or a second hello): no new handshake.
      s.announcedNext = Math.max(s.announcedNext, h.nextSeq);
      if (sample) offerOffset(s, sample.offset, sample.rtt);
      const dashcamId = s.dashcamId;
      enqueue(async () => {
        if (session !== s || s.bootKey === null) return;
        const row = await store.ensureBoot(dashcamId, s.bootKey, h.oldestSeq);
        s.floor = row.floorSeq;
        s.cursor = await store.cursor(dashcamId, s.bootKey, s.floor);
        markAck(s);
      }, 'hello (same boot)');
      return;
    }

    // The handshake: time sync, then RESUME once the boot is known.
    s.wireBoot = h.bootId;
    s.announcedNext = h.nextSeq;
    s.phase = 'syncing';
    s.echoes = 0;
    s.pings.clear();
    s.resumeDueAt = now + RESUME_AFTER_MS;
    schedulePings(s, now);
    const dashcamId = s.dashcamId;
    enqueue(async () => {
      if (session !== s) return;
      const known = await store.latestBoot(dashcamId, h.bootId);
      // A stored boot with this id but more events than the dashcam says it ever made: another boot
      // that drew the same random id (defence in depth). A new local generation keeps both.
      let bootKey = known?.bootKey ?? h.bootId;
      if (known && h.nextSeq < known.maxSeq + 1) bootKey = known.bootKey + BOOT_GENERATION;
      const row = await store.ensureBoot(dashcamId, bootKey, h.oldestSeq);
      if (session !== s || s.wireBoot !== h.bootId) return;
      s.bootKey = bootKey;
      s.floor = row.floorSeq;
      if (row.offsetMs !== null && row.rttMs !== null && (s.rttMs === null || row.rttMs < s.rttMs)) {
        s.offsetMs = row.offsetMs;
        s.rttMs = row.rttMs;
      }
      if (s.offsetMs !== null && s.rttMs !== null) await store.offerOffset(dashcamId, bootKey, s.offsetMs, s.rttMs);
      s.cursor = await store.cursor(dashcamId, bootKey, s.floor);
      s.ackSent = -1;
      s.bootReady = true;
      tick();
    }, 'hello');
    if (sample) {
      s.offsetMs = sample.offset;
      s.rttMs = sample.rtt;
    }
  }

  function freshSession(info: DashcamInfo, now: number): Session {
    return {
      dashcamId: info.dashcamId,
      info,
      upAt: now,
      helloRequestAt: null,
      helloRetryAt: null,
      helloSince: null,
      unansweredSince: null,
      deadAsked: false,
      phase: 'hello',
      wireBoot: null,
      bootKey: null,
      bootReady: false,
      floor: 0,
      cursor: 0,
      announcedNext: 0,
      offsetMs: null,
      rttMs: null,
      pings: new Map(),
      pingAt: [],
      echoes: 0,
      resumeDueAt: null,
      resyncAt: null,
      nextSyncAt: now + RESYNC_EVERY_MS,
      lastStateAt: null,
      lastStateFlags: null,
      lastFrameAt: now,
      ackDueAt: null,
      ackSent: -1,
      status: null,
    };
  }

  function markAck(s: Session): void {
    if (s.cursor !== s.ackSent && s.ackDueAt === null) s.ackDueAt = deps.now() + ACK_BATCH_MS;
  }

  function onEvent(e: DashcamEventFrame, now: number): void {
    const s = session;
    if (!s) return;
    s.announcedNext = Math.max(s.announcedNext, e.seq + 1);
    const dashcamId = s.dashcamId;
    // Read as the frame arrives, not when the chain gets to it: a drive that closes meanwhile does
    // not make an in-drive event ignored, nor one opening an earlier event in-drive. Unknown (the
    // context threw): not ignored, and the finalize window alone decides.
    let ignored = false;
    try {
      ignored = !deps.context().driveOpen;
    } catch (err) {
      report(err, 'context');
    }
    enqueue(async () => {
      if (session !== s) return;
      const bootKey = s.bootKey;
      if (bootKey === null || !s.bootReady) {
        counters.orphanEvents += 1;
        return;
      }
      const offset = s.offsetMs;
      const atMs = offset === null ? null : offset + e.tMs;
      const inserted = await store.insertEvent({
        dashcamId,
        bootKey,
        seq: e.seq,
        id: deps.newId().toLowerCase(),
        ev: e.ev,
        name: eventName(e.ev),
        tier: e.tier,
        audible: e.audible,
        detail: e.detail,
        tMs: e.tMs,
        durDs: e.durDs,
        value: e.valueX10 / 10,
        atMs,
        startedAtMs: atMs === null ? null : atMs - e.durDs * 100,
        receivedAtMs: now,
        ignored,
      });
      if (inserted) {
        counters.stored += 1;
        if (ignored) counters.ignored += 1;
      } else {
        counters.duplicates += 1;
      }
      if (e.seq >= s.cursor) s.cursor = await store.cursor(dashcamId, bootKey, s.floor);
      markAck(s);
      changed();
      armWake(deps.now());
    }, 'event');
  }

  /** A STATUS saying the dashcam watches a live face for this phone (what a covered second needs). */
  const watching = (st: Pick<LinkStatus, 'state' | 'flags'>): boolean =>
    (st.state === DASHCAM_STATE.CALIBRATING || st.state === DASHCAM_STATE.MONITORING) && (st.flags & STATUS_FLAG.LIVE) !== 0 && (st.flags & STATUS_FLAG.PRIMARY) !== 0;

  function onStatus(st: Status, now: number): void {
    const s = session;
    if (!s) return;
    const prev = s.status;
    s.status = {
      state: st.state,
      flags: st.flags,
      fpsX10: st.fpsX10,
      tempC: st.tempC,
      bondCount: st.bondCount,
      ...(st.aimLevel === undefined ? {} : { aimLevel: st.aimLevel }),
      at: now,
    };
    // A gap in the STATUSes is a gap in the watch, whatever came before and after it.
    if (prev === null || now - prev.at > STATUS_FRESH_MS || now < prev.at) watchingSince = null;
    if (!watching(s.status)) watchingSince = null;
    else watchingSince ??= now;
  }

  /** `watchingSince`, while it still holds now (the last STATUS fresh); else null. */
  function watchedSince(now: number): number | null {
    const st = session?.status ?? null;
    if (watchingSince === null || st === null || now - st.at > STATUS_FRESH_MS || now < st.at) {
      watchingSince = null;
      return null;
    }
    return watchingSince;
  }

  // ——— the link ———

  const self: DashcamLink = {
    setBluetooth(state) {
      bt = state;
      if (state !== 'on' && state !== 'unknown' && state !== 'resetting' && state !== 'turning_on') connectingNow = false;
      changed();
    },

    connecting() {
      connectingNow = true;
      changed();
    },

    infoRead(info) {
      firmware = `dms-core ${info.fwMajor}.${info.fwMinor}`;
      // No pairing read yet (the runtime is still loading): the transport already checked the INFO
      // against its target; the link takes the link-up once it knows its pairing (a re-attach).
      if (!paired) return true;
      // Another DashPal than the paired one (the transport's target changed under it): not this link.
      if (info.dashcamId !== paired.dashcamId) return false;
      changed();
      return true;
    },

    linkUp(info) {
      if (disposed || !paired) return;
      const now = deps.now();
      connectingNow = false;
      repairCause = null;
      unverifiedNow = false;
      session = freshSession(info, now);
      watchingSince = null;
      // CCCDs of bonded peers are restored silently: subscribing alone does not produce a HELLO.
      requestHello(session, now);
      changed();
      armWake(now);
    },

    linkDown() {
      watchingSince = null;
      session = null;
      connectingNow = false;
      changed();
    },

    restart() {
      const old = session;
      if (disposed || !old) return;
      const now = deps.now();
      const s = freshSession(old.info, now);
      s.upAt = old.upAt;
      s.lastFrameAt = old.lastFrameAt;
      s.lastStateAt = old.lastStateAt;
      s.status = old.status;
      // Work queued for the old session sees `session !== s` and stops.
      session = s;
      requestHello(s, now);
      changed();
      armWake(now);
    },

    unverified() {
      unverifiedNow = true;
      changed();
    },

    needsRepair(cause) {
      repairCause = cause;
      session = null;
      watchingSince = null;
      connectingNow = false;
      changed();
    },

    frame(bytes) {
      if (disposed) return;
      const now = deps.now();
      const s = session;
      const decoded = decodeTx(bytes);
      if (!decoded.ok) {
        counters.badFrames += 1;
        if (s) {
          s.lastFrameAt = now;
          s.unansweredSince = null;
        }
        changed();
        return;
      }
      if (!s) return;
      s.lastFrameAt = now;
      s.unansweredSince = null;
      const f = decoded.frame;
      switch (f.type) {
        case 'HELLO':
          s.helloSince = null;
          onHello(f, now);
          break;
        case 'STATUS':
          onStatus(f, now);
          break;
        case 'EVENT':
          onEvent(f, now);
          break;
        case 'ALERT':
        case 'ALERT_STOP':
        case 'ALERT_FALLBACK':
          // Only an older firmware sends these: its buzzer plays the alert (STATE says `can_play` 0,
          // `buzzer_too` 1). The phone neither plays, shows nor answers it.
          break;
        case 'TIME_ECHO': {
          const sentAt = s.pings.get(f.reqId);
          if (sentAt === undefined || now < sentAt) break;
          s.pings.delete(f.reqId);
          s.echoes += 1;
          offerOffset(s, Math.round((sentAt + now) / 2) - f.uptimeMs, now - sentAt);
          break;
        }
        case 'PAIRED':
          try {
            deps.onPaired?.(f.bondCount);
          } catch (e) {
            report(e, 'onPaired');
          }
          break;
        case 'AIM':
        case 'VIEW_STATE':
          for (const fn of [...viewListeners]) {
            try {
              fn(f);
            } catch (e) {
              report(e, 'view frames');
            }
          }
          break;
      }
      tick(now);
      changed();
    },

    setPaired(next) {
      const was = paired;
      const before = was?.dashcamId ?? null;
      paired = next;
      if (next !== null && was !== null && next.dashcamId === before && next.pairedAt !== was.pairedAt) {
        // A new pairing with the same DashPal (Set up again): the old key's repair is settled.
        repairCause = null;
        unverifiedNow = false;
      }
      if ((next?.dashcamId ?? null) !== before) {
        repairCause = null;
        unverifiedNow = false;
        session = null;
        watchingSince = null;
      }
      changed();
    },

    tick,

    row(row, drive) {
      if (drive.replay === true) {
        // The past (a journal row taken in again): never STATE's speed, never the sync stamp. Covered
        // only when the dashcam has been watching for this phone, unbroken, since at or before its second.
        if (!paired || !drive.recording || drive.dryRun || drive.clientTripId === null) return null;
        const since = watchedSince(deps.now());
        if (since === null || !(row.ts >= since)) return null;
        const speed = knownSpeed(row);
        const moving = speed !== null && speed >= MOVING_MPS;
        const tripId = drive.clientTripId;
        coverageChain = coverageChain.then(() => store.addCoverage(tripId, moving ? 1 : 0, moving ? 1 : 0, null)).catch((e: unknown) => report(e, 'coverage'));
        return { moving, covered: moving };
      }
      const now = deps.now();
      lastRow = { row, at: now };
      if (drive.recording && drive.clientTripId !== null) lastLive = { clientTripId: drive.clientTripId, at: now };
      tickAt(now, true);
      if (!paired || !drive.recording || drive.dryRun || drive.clientTripId === null) return null;
      const s = session;
      const speed = knownSpeed(row);
      const moving = speed !== null && speed >= MOVING_MPS;
      const st = s?.status ?? null;
      const covered = moving && s !== null && st !== null && now - st.at <= STATUS_FRESH_MS && watching(st);
      const syncedAt = synced() ? now : null;
      const tripId = drive.clientTripId;
      coverageChain = coverageChain
        .then(() => store.addCoverage(tripId, moving ? 1 : 0, covered ? 1 : 0, syncedAt))
        .catch((e: unknown) => report(e, 'coverage'));
      return { moving, covered };
    },

    async beforeFinalize(clientTripId, opts = {}) {
      if (opts.dryRun || !paired) return;
      const deadline = deps.now() + CATCH_UP_MS;
      // Every sleep also ends on a tick, so the deadline and the timer check run on each wake (a
      // foreground app moving to the background ticks the link).
      const waiting = (): boolean => deps.now() < deadline && !timersPaused();
      // The persistence chain, but never past the deadline (a long replay keeps going on its own).
      const drained = async (): Promise<void> => {
        let done = false;
        const settledChain = chain.then(() => {
          done = true;
        });
        while (!done && waiting()) await Promise.race([settledChain, nap(50)]);
      };
      while (session && session.phase !== 'resumed' && waiting()) await nap(100);
      if (session) await drained();
      while (session && !synced() && waiting()) {
        await nap(100);
        await drained();
      }
      await coverageChain;
      // Caught up now says nothing of a drive whose last live second is long gone.
      const live = lastLive !== null && lastLive.clientTripId === clientTripId ? lastLive.at : null;
      const recent = live !== null && deps.now() - live <= SYNCED_WITHIN_MS && deps.now() >= live;
      if (recent && synced()) {
        try {
          await store.addCoverage(clientTripId, 0, 0, deps.now());
        } catch (e) {
          report(e, 'coverage (drive end)');
        }
      }
    },

    async command(op, arg = 0, opts = {}) {
      if (!session) return false;
      return send({ type: 'COMMAND', op, arg }, { withResponse: opts.withResponse !== false, ...(opts.urgent === true ? { urgent: true } : {}) });
    },

    onViewFrames(fn) {
      viewListeners.add(fn);
      return () => {
        viewListeners.delete(fn);
      };
    },

    setAimStream(on) {
      if (aimStream === on) return;
      aimStream = on;
      // the shorter cadence from now: the next STATE's time again
      tick();
    },

    snapshot,

    subscribe(fn) {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },

    nextWakeAt,

    async settled() {
      let seen: Promise<void>;
      do {
        seen = chain;
        await seen;
        await coverageChain;
      } while (seen !== chain);
    },

    dispose() {
      disposed = true;
      session = null;
      watchingSince = null;
      wakeNappers();
      listeners.clear();
      deps.wake?.(null);
    },
  };

  return self;
}
