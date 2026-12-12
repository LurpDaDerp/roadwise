// The paired DashPal's status for screens that only ask whether one is paired (Analytics). The
// driving screen shows nothing of DashPal: its alerts play on its own buzzer.
import type { DashcamState } from '../runtime';
import { dashcamStatus, type DashcamStatus } from './status';
import { useDashcamSelector } from './useDashcam';

const selectChip = (s: DashcamState | null): DashcamStatus | null => (s?.link.paired ? dashcamStatus(s) : null);

/** The paired dashcam's status, or null when none is paired. */
export function useDashpalChip(): DashcamStatus | null {
  return useDashcamSelector(selectChip);
}
