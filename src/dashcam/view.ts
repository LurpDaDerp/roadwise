// The aiming picture on the phone (docs/BLE_PROTOCOL.md §3.4): VIEW records, opened by the
// transport (direction 3), reassembled into JPEG images in memory. Nothing here stores, logs or
// reports a record or an image: the images go to the flow's listeners only, and every buffer still
// open is zeroed when the stream starts again or stops.
//
// Record: [kind][ver 1][frame u8][orient u8][total u16 LE][offset u16 LE][data]. Kind 0x01 is a
// whole JPEG. Kind 0x02 (a compact picture, sent only after the phone started the stream with
// COMMAND 10 `arg` 3) is the JPEG without its header, `total` and `offset` counting its body bytes:
// the picture is the header of the most recent whole picture of this stream (its bytes up to the end
// of its start-of-scan segment, at most 1024) followed by the body; one completed with no header held
// is acknowledged and dropped. `orient` (the header's former reserved byte): bit 7 set = known, bits
// 0-1 = k, the quarter-turns the dashcam turned the picture counter-clockwise from the sensor's
// (unmirrored) to keep the face upright; 0 = unknown (firmware before the square picture). An image
// takes its first record's. At most 4 images open, of either kind, records in offset order (a
// running `next` is enough); a record off its image's place, past `total`, with a `total` above 6144
// or different from its image's gives that image up; a new image with 4 open gives up the oldest. A
// complete or given-up image is acknowledged once (COMMAND 11); a frame number among the last 128
// finished is ignored. Every stream numbers its images from 1 again, so `start()` forgets them, and
// the header, before the phone asks for a stream that is not on.

import { JPEG_HEADER_MAX, jpegHeaderLength } from './jpeg';

export const VIEW_KIND_JPEG = 0x01;
/** A compact picture: the JPEG's body, its header taken from the stream's last whole picture. */
export const VIEW_KIND_COMPACT = 0x02;
export const VIEW_VERSION = 1;
export const VIEW_HDR = 8;
export const VIEW_MAX_JPEG = 6144;
/** Images reassembled at once (the dashcam keeps at most 4 unacknowledged). */
export const VIEW_SLOTS = 4;
/** Frame numbers remembered as finished (complete or given up). */
export const VIEW_DONE_MEMORY = 128;

export interface ViewImage {
  frame: number;
  jpeg: Uint8Array;
  /** k (0-3): the picture is the sensor's turned k quarter-turns counter-clockwise; null: unknown */
  orient: ViewOrient;
}

/** A picture's orientation from its header byte: k 0-3, or null (unknown, older firmware). */
export type ViewOrient = 0 | 1 | 2 | 3 | null;

/** The header's orientation byte (bit 7 known, bits 0-1 k) as k, or null. */
export const viewOrient = (byte: number): ViewOrient => ((byte & 0x80) !== 0 ? ((byte & 3) as 0 | 1 | 2 | 3) : null);

/** What one record did: an image it completed, and the frames to acknowledge (complete or given up). */
export interface ViewPut {
  image: ViewImage | null;
  acks: number[];
}

export interface ViewAssembler {
  /** One opened record. */
  put(record: ArrayLike<number>): ViewPut;
  /** A new stream: the finished frames and the header forgotten, the open images zeroed and dropped unacknowledged. */
  start(): void;
  /** The stream stopped: the open images zeroed and dropped. */
  wipe(): void;
  /** Images open now (tests). */
  open(): number;
  /** The header held for compact pictures, its length (tests); 0 when none. */
  headerLength(): number;
}

interface Slot {
  frame: number;
  kind: number;
  orient: ViewOrient;
  total: number;
  next: number;
  /** where the record data goes in `buf`: the header's length for a compact picture laid out whole */
  at: number;
  /** the header `buf` starts with (a compact picture), or null */
  hdr: Uint8Array | null;
  buf: Uint8Array;
}

const NONE: ViewPut = Object.freeze({ image: null, acks: [] }) as ViewPut;

/** `alloc`: an image's buffer (tests check that the open ones are zeroed). */
export function createViewAssembler(o: { alloc?: (n: number) => Uint8Array } = {}): ViewAssembler {
  const alloc = o.alloc ?? ((n: number) => new Uint8Array(n));
  /** oldest first, at most VIEW_SLOTS */
  const slots: Slot[] = [];
  /** finished frame numbers: a count per number and the last VIEW_DONE_MEMORY in order */
  const doneCount = new Uint8Array(256);
  const doneRing = new Uint8Array(VIEW_DONE_MEMORY);
  let doneLen = 0;
  let donePos = 0;
  /** the stream's header for compact pictures (a copy), or null */
  let header: Uint8Array | null = null;

  function finish(f: number): void {
    if (doneLen === VIEW_DONE_MEMORY) doneCount[doneRing[donePos]!]! -= 1;
    else doneLen += 1;
    doneRing[donePos] = f;
    doneCount[f]! += 1;
    donePos = (donePos + 1) % VIEW_DONE_MEMORY;
  }

  function forgetDone(): void {
    doneCount.fill(0);
    doneLen = 0;
    donePos = 0;
  }

  function remove(s: Slot): void {
    const i = slots.indexOf(s);
    if (i >= 0) slots.splice(i, 1);
  }

  function giveUp(s: Slot, acks: number[]): void {
    s.buf.fill(0);
    remove(s);
    finish(s.frame);
    acks.push(s.frame);
  }

  function wipeAll(): void {
    for (const s of slots) s.buf.fill(0);
    slots.length = 0;
  }

  function slotOf(f: number): Slot | undefined {
    for (const s of slots) if (s.frame === f) return s;
    return undefined;
  }

  /** A whole picture completed: its header is the stream's from now on (none if it has no readable one). */
  function keepHeader(jpeg: Uint8Array): void {
    const h = jpegHeaderLength(jpeg);
    if (header && h !== null && h === header.length && sameBytes(header, jpeg)) return;
    header?.fill(0);
    header = h === null ? null : jpeg.slice(0, h);
  }

  return {
    put(rec) {
      if (rec.length < VIEW_HDR || rec[1] !== VIEW_VERSION) return NONE;
      const kind = rec[0]!;
      if (kind !== VIEW_KIND_JPEG && kind !== VIEW_KIND_COMPACT) return NONE;
      const f = rec[2]!;
      const total = rec[4]! | (rec[5]! << 8);
      const offset = rec[6]! | (rec[7]! << 8);
      const len = rec.length - VIEW_HDR;
      if (f === 0 || doneCount[f]! > 0) return NONE;
      const acks: number[] = [];
      let s = slotOf(f);
      if (!s) {
        if (slots.length >= VIEW_SLOTS) giveUp(slots[0]!, acks);
        if (total < 1 || total > VIEW_MAX_JPEG) {
          finish(f);
          acks.push(f);
          return { image: null, acks };
        }
        // A compact picture is laid out whole from the start, behind the header held now.
        const hdr = kind === VIEW_KIND_COMPACT ? header : null;
        const at = hdr ? hdr.length : 0;
        const buf = alloc(at + total);
        if (hdr) buf.set(hdr);
        s = { frame: f, kind, orient: viewOrient(rec[3]!), total, next: 0, at, hdr, buf };
        slots.push(s);
      }
      if (kind !== s.kind || offset !== s.next || offset + len > s.total || total !== s.total) {
        giveUp(s, acks);
        return { image: null, acks };
      }
      const buf = s.buf;
      const to = s.at + offset;
      if (rec instanceof Uint8Array) buf.set(rec.subarray(VIEW_HDR), to);
      else for (let i = 0; i < len; i++) buf[to + i] = rec[VIEW_HDR + i]!;
      s.next += len;
      if (s.next < s.total) return acks.length ? { image: null, acks } : NONE;
      remove(s);
      finish(f);
      acks.push(f);
      if (s.kind === VIEW_KIND_JPEG) {
        keepHeader(s.buf);
        // The slot's buffer becomes the image: the listener owns it from here.
        return { image: { frame: f, jpeg: s.buf, orient: s.orient }, acks };
      }
      // A compact picture: the header held now goes in front of its body.
      if (!header) {
        s.buf.fill(0);
        return { image: null, acks };
      }
      if (s.hdr === header) return { image: { frame: f, jpeg: s.buf, orient: s.orient }, acks };
      const jpeg = new Uint8Array(header.length + s.total);
      jpeg.set(header);
      jpeg.set(s.buf.subarray(s.at), header.length);
      s.buf.fill(0);
      return { image: { frame: f, jpeg, orient: s.orient }, acks };
    },
    start() {
      wipeAll();
      forgetDone();
      header?.fill(0);
      header = null;
    },
    wipe: wipeAll,
    open: () => slots.length,
    headerLength: () => header?.length ?? 0,
  };
}

/** `a` equals the first `a.length` bytes of `b`. */
function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (b.length < a.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** The header a compact picture can reuse is at most this long. */
export const VIEW_HEADER_MAX = JPEG_HEADER_MAX;

/** How long a compact start (COMMAND 10 `arg` 3) waits for the dashcam's VIEW_STATE before the phone starts with `arg` 1. */
export const COMPACT_ANSWER_MS = 1000;

/**
 * Which start the phone asks for on one connection: `arg` 3 (compact pictures accepted) until a
 * dashcam leaves one unanswered for 1.0 s (firmware that ignores it), then `arg` 1 for the rest of
 * the connection. A dashcam that answered an `arg` 3 start on this connection knows it: a later
 * start left unanswered (a lost write) does not give compact pictures up.
 */
export interface CompactStart {
  /** The next start's `arg`: 3, the time noted, or 1 once compact was given up. */
  arg(now: number): 1 | 3;
  /** A VIEW_STATE came: a compact start is answered. */
  answered(): void;
  /** True once, when a compact start went unanswered for COMPACT_ANSWER_MS: start again with `arg` 1. */
  expired(now: number): boolean;
  /** A new connection: compact pictures are asked for again. */
  reset(): void;
  /** `arg` 3 still in use (tests). */
  compact(): boolean;
}

export function createCompactStart(): CompactStart {
  let ok = true;
  let known = false;
  let askedAt: number | null = null;
  return {
    arg(now) {
      if (!ok) return 1;
      if (!known) askedAt ??= now;
      return 3;
    },
    answered() {
      if (askedAt !== null) known = true;
      askedAt = null;
    },
    expired(now) {
      if (askedAt === null || now - askedAt < COMPACT_ANSWER_MS) return false;
      askedAt = null;
      ok = false;
      return true;
    },
    reset() {
      ok = true;
      known = false;
      askedAt = null;
    },
    compact: () => ok,
  };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Standard base64 with padding. */
export function toBase64(bytes: ArrayLike<number>): string {
  let out = '';
  let i = 0;
  for (; i + 2 < bytes.length; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  const rest = bytes.length - i;
  if (rest === 1) {
    const n = bytes[i]! << 16;
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}==`;
  } else if (rest === 2) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
    out += `${B64[(n >> 18) & 63]!}${B64[(n >> 12) & 63]!}${B64[(n >> 6) & 63]!}=`;
  }
  return out;
}

type Btoa = (binary: string) => string;
/** Hermes' native `btoa` when there is one (React Native 0.74 and later), else null. */
const nativeBtoa = (): Btoa | null => {
  const b = (globalThis as { btoa?: unknown }).btoa;
  return typeof b === 'function' ? (b as Btoa) : null;
};
/** Bytes per `String.fromCharCode` call (well under any engine's argument limit). */
const CHUNK = 4096;

/** Base64 of the bytes: the engine's native `btoa` over a binary string when it has one, `toBase64` otherwise. */
export function fastBase64(bytes: Uint8Array, btoa: Btoa | null = nativeBtoa()): string {
  if (!btoa) return toBase64(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i += CHUNK) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK) as unknown as number[]);
  return btoa(bin);
}

/** An image as the URI the aiming screen shows (never cached: the screen loads it with `cachePolicy="none"`). */
export const jpegDataUri = (jpeg: ArrayLike<number>): string =>
  `data:image/jpeg;base64,${jpeg instanceof Uint8Array ? fastBase64(jpeg) : toBase64(jpeg)}`;
