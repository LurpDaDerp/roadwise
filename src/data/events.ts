/**
 * One change event for everything that moves SQLite under a mounted screen (M2 carry-over 6).
 *
 * M2 shipped two: `queue:changed` (something was queued) and `sync:applied` (a drain pass settled
 * something). M3 adds two more sources — hydration restoring a driver's history from the server,
 * and the drive host finalizing a trip — so the pair collapses into one event that says **what**
 * moved the rows. Every listener hears every source and decides for itself:
 *
 * - the sync runner wakes on `enqueue` and `finalize` (there is new work), and ignores `sync` and
 *   `retry` (its own pass) and `hydrate` (nothing was queued);
 * - the query cache invalidates on all of them (on `spots`, only the spots view).
 *
 * **Delivery is on a macrotask, never inline.** The callers that matter emit at the very end of a
 * write: a drain pass emits as its last statement, and the drive host announces `finalize` once the
 * finalize transaction (which queues the upload without announcing it) has committed. A listener
 * that woke a drain inline would meet SQLite's write lock (or, under sql.js, an illegal nested
 * BEGIN); by the time a `setTimeout(0)` runs, every row the listener reads is there.
 *
 * **Coalescing.** A burst of the same bare event (ten enqueues in one batch) is delivered once. A
 * `sync` event carries the pass's counts, so two of those in one macrotask are both delivered —
 * a listener counting settled work must not lose one. An event whose writer refreshed the cache
 * itself (`cacheRefreshed`) keeps that mark only while nothing else of its source joins it: a
 * plain one of the same source in the same macrotask takes the mark away, so the cache still
 * refreshes for that other writer. Nothing is scheduled while no one listens.
 *
 * **Isolation.** Each listener is guarded: one that throws is reported to the emitter's `onError`
 * and the rest still hear the event, so an invalidation bug cannot fail the drain that fired it.
 */

/**
 * What moved the rows. `wipe`: a sign-out, a handover or a deleted account emptied the phone.
 * `spots`: the problem spots were recomputed (only the spots moved). `retry`: a drain pass settled
 * nothing, but a drive's upload failed for the first time ("Not synced yet" now shows on it); the
 * server's numbers did not move. `settings`: an account's phone-kept settings came back at its
 * sign-in (`src/boot/accountCopies.ts`); no drive moved.
 */
export type ChangeSource = 'enqueue' | 'sync' | 'hydrate' | 'finalize' | 'wipe' | 'spots' | 'retry' | 'settings';

/** What a drain pass settled — the counts a `sync` change carries. */
export type SyncApplied = Readonly<{ done: number; failed: number; deferred: number }>;

export interface DataChange {
  source: ChangeSource;
  /** Present on `sync`: what the pass that just ended settled. */
  result?: SyncApplied;
  /**
   * The writer already refreshed the cache for what it wrote, and waits on that refresh (a drive
   * action: its recap shows the answer as the sheet closes). The cache listener skips the change;
   * every other listener (the sync runner's wake among them) hears it as usual.
   */
  cacheRefreshed?: true;
}

type Listener = (e: DataChange) => void;

interface Pending {
  change: DataChange;
  onError?: (err: unknown) => void;
}

/** A bare change (no counts), with its `cacheRefreshed` mark when it has one. */
const bare = (e: DataChange): DataChange => (e.cacheRefreshed === true ? { source: e.source, cacheRefreshed: true } : { source: e.source });

const listeners = new Set<Listener>();
let pending: Pending[] = [];
let scheduled = false;

/** Subscribe to every change; the returned function unsubscribes and is safe to call twice. */
export function onDataChanged(fn: (e: DataChange) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

function report(error: unknown, onError: ((err: unknown) => void) | undefined): void {
  if (onError) {
    try {
      onError(error);
    } catch {
      // A reporter that throws has nobody left to report to.
    }
    return;
  }
  if (typeof __DEV__ !== 'undefined' && __DEV__) console.warn('[data] change listener:', error);
}

function flush(): void {
  scheduled = false;
  const batch = pending;
  pending = [];
  for (const { change, onError } of batch) {
    for (const listener of [...listeners]) {
      try {
        listener(change);
      } catch (error) {
        report(error, onError);
      }
    }
  }
}

/**
 * Announce a change, delivered once the current transaction has had its chance to commit. A bare
 * event already waiting to be delivered absorbs a second of the same source; when only the one
 * waiting carries `cacheRefreshed`, it loses the mark.
 */
export function emitDataChanged(e: DataChange, onError?: (err: unknown) => void): void {
  if (listeners.size === 0) return;
  const change: DataChange = e.result === undefined ? bare(e) : { ...e };
  if (change.result === undefined) {
    const same = pending.find((p) => p.change.source === change.source && p.change.result === undefined);
    if (same) {
      if (same.change.cacheRefreshed === true && change.cacheRefreshed !== true) same.change = { source: change.source };
      return;
    }
  }
  pending.push({ change, onError });
  if (scheduled) return;
  scheduled = true;
  setTimeout(flush, 0);
}
