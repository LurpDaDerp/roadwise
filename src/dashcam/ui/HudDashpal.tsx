// DashPal on the driving screen (plan §7.10): a small static chip, top right, while a DashPal is
// paired; its dot says whether it is connected. DashPal's alerts play on its own buzzer: the screen
// shows none. Copy lives here; the HUD decides precedence.
import { memo } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { fontFamilies } from '@/ui/fonts';
import { type HudPalette } from '@/ui/drive';

import { dashpalCopy } from '../copy';
import type { DashcamState } from '../runtime';
import { dashcamStatus, type DashcamStatus } from './status';
import { useDashcamSelector } from './useDashcam';

const selectChip = (s: DashcamState | null): DashcamStatus | null => (s?.link.paired ? dashcamStatus(s) : null);

/** The paired dashcam's status for the chip, or null when none is paired. */
export function useDashpalChip(): DashcamStatus | null {
  return useDashcamSelector(selectChip);
}

function DashpalChipView({ status, palette }: { status: DashcamStatus; palette: HudPalette }) {
  // Not yet linked is a quiet grey. The camera needing re-aiming is the minor tier's yellow in place of
  // the green or the grey dot (display only: it is adjusted from Home or Settings); red still wins.
  const reaim = status.reaim && status.dot !== 'bad';
  const dot = reaim ? palette.minor : status.dot === 'ok' ? palette.gain : status.dot === 'bad' ? palette.severe : palette.inkMuted;
  return (
    <View
      testID="hud-dashpal-chip"
      accessible
      accessibilityLabel={`${dashpalCopy.chip}: ${status.label}${reaim ? ` · ${dashpalCopy.screen.reaim.needs}` : ''}`}
      style={[styles.chip, { backgroundColor: palette.chrome, borderColor: palette.chromeEdge }]}
    >
      <View testID={`hud-dashpal-dot-${reaim ? 'reaim' : status.dot}`} style={[styles.dot, { backgroundColor: dot }]} />
      <Text allowFontScaling={false} style={[styles.chipText, { color: palette.inkMuted }]}>
        {dashpalCopy.chip}
      </Text>
    </View>
  );
}

export const DashpalChip = memo(DashpalChipView);

const styles = StyleSheet.create({
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chipText: { fontFamily: fontFamilies.fieldBold, fontSize: 14, lineHeight: 18 },
});
