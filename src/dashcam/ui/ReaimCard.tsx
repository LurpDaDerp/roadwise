import { Ionicons } from '@expo/vector-icons';
import { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { Card, IconButton, Text, useTheme, withActivate } from '@/ui';

import { dashpalCopy } from '../copy';
import type { DashcamState } from '../runtime';
import { ReaimSheet } from './ReaimSheet';
import { useDashcamSelector } from './useDashcam';

const copy = dashpalCopy.screen.reaim;

const selectReaim = (s: DashcamState | null): boolean => s?.reaim === true && s.link.paired !== null;

/** Closed with its ✕ ("Not now"): hidden until RoadWise next starts. */
let snoozed = false;
const listeners = new Set<() => void>();
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
const readSnoozed = () => snoozed;
function setSnoozed(next: boolean): void {
  snoozed = next;
  for (const l of listeners) l();
}
/** Tests: forget a "Not now". */
export const resetReaimSnooze = (): void => setSnoozed(false);

/** The camera on a disc of the minor tier's colour at the card's left, as Home's other action cards carry their icon. */
function ReaimDisc() {
  const t = useTheme();
  return (
    <View
      style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.warningFaint }}
      testID="home-dashpal-reaim-icon"
    >
      <Ionicons name="videocam" size={t.size.iconLg} color={t.colors.warning} accessible={false} />
    </View>
  );
}

/**
 * Home's reminder that the paired DashPal's camera needs adjusting (its STATUS bit 7, kept while the
 * DashPal is off), directly under the drive card: a tap opens DashPal's camera view (`ReaimSheet`)
 * over Home, to tilt or turn the camera by. Its ✕ (top right, also the screen reader's "Not now")
 * hides it until RoadWise next starts; it goes for good when the DashPal says its camera is fine
 * again. Never while a drive is open (`hidden`). An open camera view stays when the card goes:
 * DashPal clears its flag once the picture shows, and a drive that opens meanwhile gets "Finish your
 * drive first." in the view.
 */
export function ReaimCard({ hidden = false }: { hidden?: boolean }) {
  const th = useTheme();
  const show = useDashcamSelector(selectReaim);
  const isSnoozed = useSyncExternalStore(subscribe, readSnoozed, readSnoozed);
  const [aim, setAim] = useState(false);
  const open = () => setAim(true);
  return (
    <>
      {show && !hidden && !isSnoozed ? (
        <Card
          onPress={open}
          accessibilityLabel={`${copy.homeTitle}. ${copy.homeBody}`}
          accessibilityHint={copy.homeHint}
          // VoiceOver reads the card as one button, so its ✕ is an action on it too.
          accessibilityActions={withActivate({ name: 'dismiss', label: copy.homeNotNow })}
          onAccessibilityAction={(e) => {
            if (e.nativeEvent.actionName === 'activate') open();
            else if (e.nativeEvent.actionName === 'dismiss') setSnoozed(true);
          }}
          testID="home-dashpal-reaim"
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: th.space.md }}>
            <ReaimDisc />
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="headline">{copy.homeTitle}</Text>
              <Text variant="subhead" tone="muted">
                {copy.homeBody}
              </Text>
            </View>
            <IconButton
              icon="close"
              accessibilityLabel={copy.homeNotNow}
              onPress={() => setSnoozed(true)}
              variant="plain"
              style={{ alignSelf: 'flex-start' }}
              testID="home-dashpal-reaim-dismiss"
            />
          </View>
        </Card>
      ) : null}
      <ReaimSheet visible={aim} onClose={() => setAim(false)} />
    </>
  );
}
