// The `DriveDetect` contract (plan §3.1.1): the native drive detector's bridge, a second Expo module
// in drive-sense (`ios/DriveDetectModule.swift`, and on Android `DriveDetectModule.kt`, which has no
// car link yet: no car methods and no `carLink` event). Jest, Expo Go and web have no such module:
// `DriveDetect.available` is false there and every method but `wipe` and `appForeground` rejects
// (they resolve). The shared `DriveSense` contract (`../types.ts`) is unchanged by it apart from the
// bridge-only `seq` on rows.
import type { DetectMissing, DetectPhase, DetectStatus, StartSource } from './policy';

export type { DetectMissing, DetectPhase, DetectStatus, StartSource };

/** Keep identical to `Events(...)` in `ios/DriveDetectModule.swift` (the native text test compares them). */
export const DRIVE_DETECT_EVENTS = ['detectState', 'driveStarted', 'driveEnded', 'carLink'] as const;

/** One `AsyncFunction` each in `ios/DriveDetectModule.swift`. */
export const DRIVE_DETECT_METHODS = [
  'setArmed',
  'getState',
  'requestAlways',
  'startWaiting',
  'extendWaiting',
  'cancelWaiting',
  'notDriving',
  'listDrives',
  'readRows',
  'discardDrive',
  'wipe',
  'appForeground',
  'setStartNote',
  'setCarOnly',
  'carLinkState',
  'pairCar',
  'forgetCar',
  'notMyCar',
  'restoreCarLink',
] as const;

/** `discardDrive` on the live drive. Every other method never rejects. */
export const DRIVE_DETECT_ERROR_CODES = ['E_BUSY'] as const;

export type DriveDetectMethod = (typeof DRIVE_DETECT_METHODS)[number];
export type DriveDetectErrorCode = (typeof DRIVE_DETECT_ERROR_CODES)[number];

export type DriveOrigin = 'auto' | 'manual';
/** Why native stopped sensing on its own ('js' is journaled but never crosses as an event). */
export type EndCauseNative = 'still' | 'walking' | 'limit' | 'orphan' | 'cancelled';

export interface DetectPermissions {
  location: 'none' | 'whenInUse' | 'always';
  precise: boolean;
  motion: 'granted' | 'denied' | 'undetermined' | 'unavailable';
  backgroundRefresh: 'available' | 'denied' | 'restricted';
  /** `ActivityAuthorizationInfo().areActivitiesEnabled` */
  liveActivities: boolean;
  /** The one-shot Always request is still available (While Using held, not yet asked). */
  canAskAlways: boolean;
}

export interface DetectLastEndState {
  /** When the end was decided. */
  decidedAt: number;
  /** The JS cut when JS ended it, else = decidedAt. */
  cut: number;
  lat: number;
  lng: number;
  driveId: string;
}

export interface DetectState {
  /** Detection runs: JS armed it and the permissions hold. */
  armed: boolean;
  ownerId: string | null;
  state: DetectPhase;
  origin: DriveOrigin | null;
  /** The live drive (recording or ending); = the JS client_trip_id (lowercase UUID). */
  driveId: string | null;
  /** The live drive's traced start, epoch ms. */
  startedAt: number | null;
  /** When the state was entered, epoch ms. */
  since: number;
  /** A Start-card drive still waiting for driving speed: its deadline (5 min from the tap or the last touch). */
  waitUntil: number | null;
  lastEnd: DetectLastEndState | null;
  /** The 3 h cap while suppressed. */
  suppressedUntil: number | null;
  status: DetectStatus;
  /** Non-empty only with status 'needs'. */
  missing: DetectMissing[];
  permissions: DetectPermissions;
  /** Journal files rotated away undrained since the last `getState`. */
  journalDropped: number;
}

export interface DriveStartedEvent {
  driveId: string;
  origin: DriveOrigin;
  startedAt: number;
  startSource: StartSource;
  startLat: number | null;
  startLng: number | null;
  /** Native's warm-up hint: within 5 min and 150 m of the last end (JS decides the warm-up itself). */
  continues: boolean;
  confirmedAt: number;
  firstSeq: number;
}

export interface DriveEndedEvent {
  driveId: string;
  endedAt: number;
  cause: EndCauseNative;
  decidedAt: number;
  lastSeq: number;
  lastRowTs: number | null;
}

export type DetectReason =
  | 'armed'
  | 'disarmed'
  | 'wake:slc'
  | 'wake:region'
  | 'wake:visit'
  | 'wake:app'
  /** Android only: a paired car's Bluetooth connecting (iPhone has no such wake). */
  | 'wake:car'
  | 'linger'
  | 'waiting'
  | 'extended'
  | 'confirmed'
  | 'timeout'
  | 'cap'
  | 'waitTimeout'
  | 'cancelled'
  | 'walking'
  | 'stillClock'
  | 'moved'
  | 'ended'
  | 'notDriving'
  | 'suppressionEnded'
  | 'resumed'
  | 'permissionLost'
  /**
   * Android only: Battery Saver switched on or off while RoadWise's JS runs (the permission rows
   * read the phone again; nothing in detection changes).
   */
  | 'batterySaver';

export const DETECT_REASONS: readonly DetectReason[] = [
  'armed',
  'disarmed',
  'wake:slc',
  'wake:region',
  'wake:visit',
  'wake:app',
  'wake:car',
  'linger',
  'waiting',
  'extended',
  'confirmed',
  'timeout',
  'cap',
  'waitTimeout',
  'cancelled',
  'walking',
  'stillClock',
  'moved',
  'ended',
  'notDriving',
  'suppressionEnded',
  'resumed',
  'permissionLost',
  'batterySaver',
];

export interface DetectStateEvent extends DetectState {
  reason: DetectReason;
}

export interface JournaledDrive {
  driveId: string;
  origin: DriveOrigin;
  startedAt: number;
  startSource: StartSource;
  startLat: number | null;
  startLng: number | null;
  continues: boolean;
  confirmedAt: number;
  firstSeq: number;
  /** 0 before any row. */
  lastSeq: number;
  lastRowTs: number | null;
  bytes: number;
  ended: { endedAt: number; cause: EndCauseNative | 'js'; decidedAt: number } | null;
}

/**
 * An output the car link reads (AVAudioSession's names; `carAudio` is CarPlay on iPhone, Android
 * Auto on Android, and `bluetoothHFP` Android's SCO output). Bluetooth LE outputs and hearing aids
 * are never read: an LE audio output is a hearing aid or earbuds, never a car.
 */
export type CarPortType = 'bluetoothA2DP' | 'bluetoothHFP' | 'carAudio';
export const CAR_PORT_TYPES: readonly CarPortType[] = ['bluetoothA2DP', 'bluetoothHFP', 'carAudio'];

/**
 * One Bluetooth or CarPlay (Android Auto) output: matched on `uid` (a renamed car keeps it: iOS's
 * port uid, Android's Bluetooth address; Android Auto is the car's own Bluetooth output as
 * `carAudio`, or `android-auto` when that car cannot be told); `name` is the phone's name for it now.
 */
export interface CarOutput {
  uid: string;
  name: string;
  type: CarPortType;
}

export interface PairedCar extends CarOutput {
  pairedAt: number;
}

/** A drive that reached driving speed, and the outputs current for most of its rows (2 min or more). */
export interface CarDriveSeen {
  driveId: string;
  endedAt: number;
  outputs: CarOutput[];
}

/**
 * The car link (round 11), all native: the Bluetooth and CarPlay outputs now (iPhone: the audio
 * route's; Android: every connected Bluetooth audio output, and Android Auto in CarPlay's place;
 * read only, never changed), the paired cars (at most 3, kept natively so the detector reads them
 * with no JS), whether a paired car or CarPlay is current, the outputs of the last 3 drives (oldest
 * first) and the uids marked "Not my car". `goneSince`: the debounced "car disconnected since" of
 * the live drive: when the link went away, continuously since, in a drive that had it; null while a
 * paired car or CarPlay is current, outside a drive, or when the link was never up during it (a
 * flap clears it).
 */
export interface CarLinkState {
  current: CarOutput[];
  cars: PairedCar[];
  linked: boolean;
  goneSince: number | null;
  drives: CarDriveSeen[];
  notMine: string[];
}

export type DriveDetectEvents = {
  detectState: DetectStateEvent;
  driveStarted: DriveStartedEvent;
  driveEnded: DriveEndedEvent;
  /** The car link changed (the route, a pairing, a drive's outputs). Live only: never buffered for a late listener. */
  carLink: CarLinkState;
};

export type DriveDetectEvent = keyof DriveDetectEvents;

/**
 * `ok`: the drive opened at the tap (`driveId`, `startedAt`), waiting for driving speed until
 * `waitUntil`. A native build from before the drive opened at the tap answers only `{ ok, waitUntil }`:
 * then `driveId` and `startedAt` are null (`getState` has the drive, if one records).
 */
export type StartWaitingResult =
  | { ok: true; waitUntil: number; driveId: string | null; startedAt: number | null }
  | { ok: false; reason: 'permission' | 'busy' | 'unavailable' };

export interface ReadRowsResult {
  /** `row` event payloads with their `seq`: validate each with `parseRow`. */
  rows: unknown[];
  lastSeq: number;
  done: boolean;
}

export interface DetectSubscription {
  remove(): void;
}

export interface DriveDetectApi {
  /** False in Jest, Expo Go and web: every method but `wipe` and `appForeground` then rejects and every listener is inert. */
  readonly available: boolean;
  /** The native build has the car link (`carLinkState`): iPhone and Android; false in Jest, web and older native builds. */
  readonly carLinkAvailable?: boolean;
  /** Arms (needs Always + Precise + Motion, else resolves status 'needs' and stays off) or disarms. Never rejects. */
  setArmed(armed: boolean, ownerId: string): Promise<DetectState>;
  getState(): Promise<DetectState>;
  /**
   * iOS: the one Always request, only from While Using, once (cleared when the authorisation goes
   * back to not determined); otherwise the current answer. Android 10+: While Using first when
   * location is not allowed at all, then "Allow all the time" (Android 10 shows its dialog; 11+ opens
   * RoadWise's location settings page and answers when the driver returns), every time it is called
   * from a screen; the answer is the grant then. Never rejects. JS shows Play's prominent disclosure
   * right before every Android call.
   */
  requestAlways(): Promise<'always' | 'whenInUse' | 'denied'>;
  /**
   * The Start card: a manual drive opens at once, from the tap, journaled like any drive and announced
   * with `driveStarted` (While Using + Precise is enough; the app is in front). It waits for driving
   * speed (two trusted readings at 10 mph or more in a row, as JS's wait) until `waitUntil` (5 min):
   * meanwhile native's safety stop never ends it on a walk, and on the still clock only past that
   * deadline. JS ends it unsaved at the deadline; a relaunch ends native's wait too.
   */
  startWaiting(): Promise<StartWaitingResult>;
  /** Any touch while the Start-card drive waits: the 5 min start again; the new waitUntil, or null when it waits no more. */
  extendWaiting(): Promise<number | null>;
  cancelWaiting(): Promise<void>;
  /** "Not driving?": cancel the live drive (journal deleted) and suppress detection. No-op when nothing records. */
  notDriving(): Promise<void>;
  listDrives(): Promise<JournaledDrive[]>;
  /** Rows with seq > afterSeq, in order, at most `limit` (1-600); `done` when the file holds no more. */
  readRows(driveId: string, afterSeq: number, limit: number): Promise<ReadRowsResult>;
  /** Deletes the journal file; resolves even when none exists; rejects E_BUSY for the live drive. */
  discardDrive(driveId: string): Promise<void>;
  /**
   * The sign-out, device and account-switch wipes: any candidate, Start-card wait, recording drive
   * or "Not driving?" rest stops (no `driveEnded`: JS ends its own drive first), EVERY journal file is
   * deleted, the last end, the parked region, the rest and the drive are forgotten, and the detector
   * is left off with no owner (a later `setArmed(true, owner)` arms it again). Resolves once the
   * files are gone. With no native module, a no-op that resolves.
   */
  wipe(): Promise<void>;
  /**
   * RoadWise came to the front: an `app` wake (the native detector also takes one by itself on
   * `didBecomeActive`). Like a significant-change wake it opens an auto candidate only with car
   * motion in the last 2 min, the driver not on foot, but it ignores the rest after an empty
   * candidate; nothing while disarmed, watching, recording or resting. On Android it also resumes a
   * drive Android would not let resume behind, and reads the motion history Play services' activity
   * transitions built. With no native module (or a native build without it), a no-op that resolves.
   */
  appForeground(): Promise<void>;
  /**
   * Settings › Notifications › "Drive started": whether an automatic drive that starts while
   * RoadWise isn't in front posts the "drive started" note (kept natively, so a drive that starts
   * with no JS running reads it; on until switched off). Off also takes a posted note down. With no
   * native module (or a native build without it), a no-op that resolves.
   */
  setStartNote(on: boolean): Promise<void>;
  /**
   * Settings › Your car › "Only with my car": with it on and a car paired, an automatic drive starts
   * (by any path) only while a paired car or CarPlay (Android Auto) is connected (`carGate`); a
   * Start drive never waits on it. Kept natively, so a drive that starts with no JS running reads
   * it; off until switched on; `wipe` turns it off. With no native module (or a native build
   * without it), a no-op that resolves.
   */
  setCarOnly(on: boolean): Promise<void>;
  /** The car link now (the outputs read afresh). Rejects in a native build without it. */
  carLinkState(): Promise<CarLinkState>;
  /**
   * Pairs an output by uid: one current now, else one a recent drive saw; at most 3 cars, each once;
   * it leaves "Not my car". Only from the driver's tap: never silently. Anything else changes nothing.
   */
  pairCar(uid: string): Promise<CarLinkState>;
  forgetCar(uid: string): Promise<CarLinkState>;
  /** Never suggested again (the newest 20 are kept). */
  notMyCar(uid: string): Promise<CarLinkState>;
  /**
   * An account's own pairings handed back as it signs in again on this phone (JS keeps a copy of
   * them per account while it is away: `src/boot/accountCopies.ts`): its cars join the ones paired
   * now (at most 3, each once) and its "Not my car" uids join that list (the newest 20, none a paired
   * car). The drives seen stay as they are. Only for the account's own copy, never a new pairing.
   * Null with no native module or in a native build without it.
   */
  restoreCarLink(cars: PairedCar[], notMine: string[]): Promise<CarLinkState | null>;
  /** A payload that fails validation is dropped (counted by `droppedDetectEvents`), never passed on. */
  addListener<E extends DriveDetectEvent>(event: E, fn: (p: DriveDetectEvents[E]) => void): DetectSubscription;
}
