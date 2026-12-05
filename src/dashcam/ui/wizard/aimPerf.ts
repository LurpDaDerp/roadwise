// What the aiming picture costs on the phone, for a developer with a phone in hand: the time from
// an image's arrival (reassembled, turned into its URI) to its layer reporting it decoded and shown,
// and how many images a second are shown. In development builds it logs a line every 5 s while
// images come; in release builds it keeps no data and logs nothing. It never sees an image, a URI
// or a byte of one: the screen hands it a number per image, and it keeps only times.

/** How often a development build logs its line. */
export const AIM_PERF_EVERY_MS = 5000;
/** Arrivals remembered at once (an image dropped while another decoded never reports shown). */
const PENDING_MAX = 8;

export interface AimPerfWindow {
  shown: number;
  dropped: number;
  /** decode-and-show times (ms) of the images shown */
  showMs: number[];
  /** the window's length (ms) */
  spanMs: number;
}

export interface AimPerf {
  /** An image arrived: its number, for `shown`. */
  arrived(): number;
  shown(id: number): void;
  /** The window so far, and a new one started (tests and the log). */
  take(): AimPerfWindow;
}

export function createAimPerf(o: { now: () => number; enabled: boolean; log?: (line: string) => void }): AimPerf {
  const pending = new Map<number, number>();
  let seq = 0;
  let from = o.now();
  let shown = 0;
  let dropped = 0;
  let showMs: number[] = [];

  function take(): AimPerfWindow {
    const now = o.now();
    const w = { shown, dropped, showMs, spanMs: now - from };
    from = now;
    shown = 0;
    dropped = 0;
    showMs = [];
    return w;
  }

  function maybeLog(): void {
    if (!o.log || o.now() - from < AIM_PERF_EVERY_MS) return;
    const w = take();
    if (w.shown === 0 && w.dropped === 0) return;
    const sorted = [...w.showMs].sort((a, b) => a - b);
    const p = (q: number): string => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!.toFixed(0) : '-');
    o.log(`[dashpal] aim picture: ${((w.shown * 1000) / w.spanMs).toFixed(1)} shown/s, ${w.dropped} dropped, decode+show p50 ${p(0.5)} ms p90 ${p(0.9)} ms`);
  }

  return {
    arrived() {
      seq += 1;
      if (!o.enabled) return seq;
      if (pending.size >= PENDING_MAX) {
        const oldest = pending.keys().next().value as number;
        pending.delete(oldest);
        dropped += 1;
      }
      pending.set(seq, o.now());
      return seq;
    },
    shown(id) {
      if (!o.enabled) return;
      const at = pending.get(id);
      if (at === undefined) return;
      // Images that arrived before this one and never showed were dropped for it.
      for (const [k] of pending) {
        if (k === id) break;
        pending.delete(k);
        dropped += 1;
      }
      pending.delete(id);
      shown += 1;
      showMs.push(o.now() - at);
      maybeLog();
    },
    take,
  };
}

const clock = (): number => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now());

export const aimPerf: AimPerf = createAimPerf({
  now: clock,
  enabled: typeof __DEV__ !== 'undefined' && __DEV__ && process.env.NODE_ENV !== 'test',
  log: (line) => console.log(line),
});
