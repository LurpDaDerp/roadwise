import { Ionicons } from '@expo/vector-icons';
import { useState, useSyncExternalStore } from 'react';
import { View } from 'react-native';

import { Card, IconButton, Text, useTheme, withActivate, withAlpha } from '@/ui';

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

/** The camera on a darker disc at the card's left, as Home's other action cards carry their icon. */
function ReaimDisc({ ink }: { ink: string }) {
  const t = useTheme();
  return (
    <View
      style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: withAlpha(ink, 0.1) }}
      testID="home-dashpal-reaim-icon"
    >
      <Ionicons name="videocam" size={t.size.iconLg} color={ink} accessible={false} />
    </View>
  );
}

/**
 * Home's reminder that the paired DashPal's camera needs adjusting (its STATUS bit 7, kept while the
 * DashPal is off), directly under the drive card: the action cards' layout on the minor tier's yellow
 * with its dark ink; a tap opens DashPal's camera view (`ReaimSheet`) over Home, to tilt or turn the
 * camera by. Its ✕ (top right, also the screen reader's "Not now") hides it until RoadWise next
 * starts, when it shows again; it goes when the DashPal says its camera is fine again, when it is
 * forgotten, and while 3 drives in a row ended without it connected (the runtime's `reaim`, back once
 * it connects still asking). Never while a drive is open (`hidden`). An open camera view stays when the card goes:
 * DashPal clears its flag once the picture shows, and a drive that opens meanwhile gets "Finish your
 * drive first." in the view.
 */
export function ReaimCard({ hidden = false }: { hidden?: boolean }) {
  const th = useTheme();
  const show = useDashcamSelector(selectReaim);
  const isSnoozed = useSyncExternalStore(subscribe, readSnoozed, readSnoozed);
  const [aim, setAim] = useState(false);
  const open = () => setAim(true);
  const yellow = th.colors.signal.minor;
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
          style={{ backgroundColor: yellow.fill }}
          testID="home-dashpal-reaim"
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: th.space.md }}>
            <ReaimDisc ink={yellow.onFill} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text variant="headline" style={{ color: yellow.onFill }}>
                {copy.homeTitle}
              </Text>
              <Text variant="subhead" style={{ color: yellow.onFill }}>
                {copy.homeBody}
              </Text>
            </View>
            <IconButton
              icon="close"
              accessibilityLabel={copy.homeNotNow}
              onPress={() => setSnoozed(true)}
              variant="plain"
              color={yellow.onFill}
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
