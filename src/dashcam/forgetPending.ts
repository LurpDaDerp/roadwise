// A forgotten pairing the DashPal has not confirmed deleting (`dashpal.forgetPending`, secure.ts):
// when the driver forgets DashPal and the DashPal cannot be told (out of range, the write failed, no
// disconnect after COMMAND 4), the key is kept on the phone, never in an account, and this asks that
// DashPal again the next time it is reachable: a setup connection, a session under the forgotten
// key, COMMAND 4, confirmed by the DashPal ending the connection (it does so about 40 ms after
// deleting the phone). The record goes once the DashPal confirms, says it does not know the phone
// (R_UNKNOWN_PHONE), is paired again from this phone (setup.ts proves `prev_id` with it, so the
// DashPal replaces the record), or after 30 days.
import { COMMAND, encodeRx } from './protocol';
import type { DashpalSecrets, ForgetPending } from './secure';
import type { DashcamTransport } from './transport';

/** A pending forget older than this is dropped unconfirmed. */
export const FORGET_PENDING_MAX_MS = 30 * 24 * 60 * 60 * 1000;
/** How long the DashPal has to end the connection after COMMAND 4. */
export const FORGET_CONFIRM_MS = 2000;
/** While RoadWise stays in front, an attempt that could not confirm is made again after this. */
export const FORGET_RETRY_MS = 30_000;
/** The connect's bound for one attempt (the DashPal may be out of range). */
export const FORGET_CONNECT_MS = 6000;
const POLL_MS = 50;

export interface ForgetPendingDeps {
  secrets: DashpalSecrets;
  transport: () => DashcamTransport | null;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  onError?: (e: unknown, ctx: string) => void;
}

/** What one attempt did: confirmed (or dropped: unknown phone, too old), kept for later, or nothing pending. */
export type ForgetOutcome = 'done' | 'kept' | 'none';

/** Per phone (its SecureStore entries): the attempt under way and the setups holding attempts off. */
const phones = new WeakMap<DashpalSecrets, { running: Promise<ForgetOutcome> | null; holds: number }>();
const stateOf = (secrets: DashpalSecrets) => {
  let s = phones.get(secrets);
  if (!s) phones.set(secrets, (s = { running: null, holds: 0 }));
  return s;
};

/**
 * A setup under way holds attempts off (its own connection must not be taken or ended): until the
 * returned function. The setup runs its own attempt before it searches.
 */
export function holdForgetAttempts(secrets: DashpalSecrets): () => void {
  const s = stateOf(secrets);
  s.holds++;
  let done = false;
  return () => {
    if (done) return;
    done = true;
    s.holds--;
  };
}

/**
 * One attempt (never two at once: a second call joins the one under way). `held: true` for the
 * setup's own attempt, made under its hold.
 */
export function completePendingForget(deps: ForgetPendingDeps, o: { connectMs?: number; held?: boolean } = {}): Promise<ForgetOutcome> {
  const s = stateOf(deps.secrets);
  if (s.running) return s.running;
  if (s.holds > (o.held === true ? 1 : 0)) return Promise.resolve('kept');
  const run = attempt(deps, o.connectMs ?? FORGET_CONNECT_MS).finally(() => {
    if (s.running === run) s.running = null;
  });
  s.running = run;
  return run;
}

async function attempt(deps: ForgetPendingDeps, connectMs: number): Promise<ForgetOutcome> {
  const report = (e: unknown, ctx: string) => {
    try {
      deps.onError?.(e, `forget pending: ${ctx}`);
    } catch {
      // reporting never fails the attempt
    }
  };
  const p = await deps.secrets.readForgetPending().catch((e: unknown) => {
    report(e, 'read');
    return null;
  });
  if (!p) return 'none';
  const drop = async (): Promise<ForgetOutcome> => {
    await deps.secrets.deleteForgetPending().catch((e: unknown) => report(e, 'delete'));
    return 'done';
  };
  if (deps.now() - p.at > FORGET_PENDING_MAX_MS || deps.now() < p.at - FORGET_PENDING_MAX_MS) return drop();
  let t: DashcamTransport | null = null;
  try {
    t = deps.transport();
  } catch (e) {
    report(e, 'transport');
  }
  if (!t) return 'kept';
  const id = p.peripheralId;
  let connected = false;
  try {
    // A connection to it already (a setup's): not this attempt's to use.
    if (t.setupLinkUp(id)) return 'kept';
    await t.setupConnect(id, { timeoutMs: connectMs });
    connected = true;
    const info = await t.readInfo(id);
    if (!info?.nonce || info.dashcamId !== p.dashcamId) return 'kept';
    const s = await t.startSession(id, info, { phoneId: p.phoneId, kPair: p.kPair });
    if (s.kind === 'unknown_phone') return await drop();
    if (s.kind !== 'up') return 'kept';
    await t.writeSealed(id, encodeRx({ type: 'COMMAND', op: COMMAND.FORGET_ME, arg: 0 }));
    // The DashPal deletes the phone, then ends the connection.
    const until = deps.now() + FORGET_CONFIRM_MS;
    for (let n = 0; t.setupLinkUp(id) && deps.now() < until && n * POLL_MS < FORGET_CONFIRM_MS; n++) await deps.sleep(POLL_MS);
    if (t.setupLinkUp(id)) return 'kept';
    connected = false;
    return await drop();
  } catch (e) {
    report(e, 'attempt');
    return 'kept';
  } finally {
    if (connected) await t.disconnect(id).catch((e: unknown) => report(e, 'disconnect'));
  }
}

/** The pending forget's key for `dashcamId` (to prove `prev_id` when this phone sets that DashPal up again), or null. */
export async function pendingForgetFor(secrets: DashpalSecrets, dashcamId: string): Promise<ForgetPending | null> {
  const p = await secrets.readForgetPending().catch(() => null);
  return p && p.dashcamId === dashcamId ? p : null;
}
