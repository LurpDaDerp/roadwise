/**
 * After a deletion: this phone keeps nothing of the account either. The handover's own wipe
 * (`wipeDevice`: every local table and the drive summaries still scheduled), run straight after
 * the sign-out rather than at the next sign-in, and the account's copy of its settings
 * (`src/boot/accountCopies.ts`) goes with it, so a later sign-in never brings them back. The
 * copy is dropped again once the wipe is done, in case the sign-out's own wipe saved it meanwhile.
 */
import { forgetAccountCopy } from '@/boot/accountCopies';
import { wipeDevice } from '@/boot/device';
import type { Db } from '@/data/db/driver';

export async function wipeThisPhone(db: Db, deletedUid: string | null = null): Promise<void> {
  await wipeDevice(db, { account: 'forget', forgetUid: deletedUid });
  if (deletedUid) await forgetAccountCopy(db, deletedUid);
}
