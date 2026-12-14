// Home's "Where did I park?" (both phones), right under Start drive: the latest kept drive ended
// away from the saved Home (`model.ts`), so the car is still there. The card shows the drive's end
// label and when it ended; a tap opens the map back to the car (`ParkedMapScreen.tsx`), the ✕ top
// right closes it. Gone once the car is found (Done on the map), on ✕, and after the next drive
// (its end replaces it). Never during a drive.
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useState } from 'react';
import { Platform, View } from 'react-native';

import { useDataSource } from '@/data/queries/context';
import { useDrive } from '@/drive/useDrive';
import { formatWhen } from '@/features/drives/format';
import { RowIcon, Section } from '@/features/settings/parts';
import { Card, IconButton, ListRow, Text, useTheme, withActivate } from '@/ui';

import { parkedCopy as copy } from './copy';
import { markParkedDone, onParkedChanged, readParkedSpot, type ParkedSpot } from './model';

/** The map back to the car. */
export const PARKED_MAP_HREF = '/parked' as const;
/** The map from Settings › Your car: the latest drive's end, at Home or after Done too. */
export const PARKED_MAP_ANY_HREF = '/parked?any=1' as const;

function ParkedDisc() {
  const t = useTheme();
  return (
    <View style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: t.colors.accentFaint }}>
      <Ionicons name="car" size={t.size.iconLg} color={t.colors.accent} accessible={false} />
    </View>
  );
}

/** The card itself. */
export function ParkedCardView({ spot, onOpen, onDismiss }: { spot: ParkedSpot; onOpen: () => void; onDismiss: () => void }) {
  const t = useTheme();
  const line = copy.line(spot.label, formatWhen(spot.parkedAt));
  return (
    <Card
      onPress={onOpen}
      accessibilityLabel={`${copy.title} ${line}`}
      accessibilityHint={copy.openHint}
      // VoiceOver reads the card as one button, so its ✕ is an action on it too.
      accessibilityActions={withActivate({ name: 'dismiss', label: copy.dismiss })}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === 'activate') onOpen();
        else if (e.nativeEvent.actionName === 'dismiss') onDismiss();
      }}
      testID="home-parked"
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.md }}>
        <ParkedDisc />
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="headline">{copy.title}</Text>
          <Text variant="subhead" tone="muted" testID="home-parked-line">
            {line}
          </Text>
        </View>
        <IconButton icon="close" accessibilityLabel={copy.dismiss} onPress={onDismiss} variant="plain" style={{ alignSelf: 'flex-start' }} testID="home-parked-dismiss" />
      </View>
    </Card>
  );
}

/** Home's slot: the car's spot while it stands, else nothing. Read on focus, at a drive's end and when the card is closed. */
export function HomeParkedCard({ hidden }: { hidden: boolean }) {
  const { db } = useDataSource();
  const router = useRouter();
  const lastFinalized = useDrive((d) => d.lastFinalized);
  const [spot, setSpot] = useState<ParkedSpot | null>(null);
  // Both phones; nothing on web.
  const native = Platform.OS === 'ios' || Platform.OS === 'android';

  const reload = useCallback(() => {
    if (!native) return () => {};
    let live = true;
    readParkedSpot(db).then(
      (s) => {
        if (live) setSpot(s);
      },
      () => {
        if (live) setSpot(null);
      }
    );
    return () => {
      live = false;
    };
  }, [db, native]);
  useFocusEffect(reload);
  useEffect(() => reload(), [reload, lastFinalized]);
  useEffect(() => onParkedChanged(() => void reload()), [reload]);

  if (!native || hidden || spot === null) return null;
  return (
    <ParkedCardView
      spot={spot}
      onOpen={() => router.push(PARKED_MAP_HREF)}
      onDismiss={() => {
        setSpot(null);
        void markParkedDone(db, spot.driveId).catch(() => {});
      }}
    />
  );
}

/**
 * "Where did I park?", always here (both phones): the map back to where the latest kept drive ended,
 * even at Home or after Home's card is gone. Hidden with no such drive. Read on focus.
 */
export function ParkedSettingsRow() {
  const { db } = useDataSource();
  const router = useRouter();
  const [spot, setSpot] = useState<ParkedSpot | null>(null);
  const native = Platform.OS === 'ios' || Platform.OS === 'android';
  useFocusEffect(
    useCallback(() => {
      if (!native) return;
      let live = true;
      readParkedSpot(db, true).then(
        (s) => {
          if (live) setSpot(s);
        },
        () => {
          if (live) setSpot(null);
        }
      );
      return () => {
        live = false;
      };
    }, [db, native])
  );
  if (!native || spot === null) return null;
  return (
    <Section testID="car-parked">
      <ListRow
        title={copy.title}
        subtitle={copy.line(spot.label, formatWhen(spot.parkedAt))}
        leading={<RowIcon name="car-outline" />}
        accessibilityHint={copy.openHint}
        onPress={() => router.push(PARKED_MAP_ANY_HREF)}
        testID="car-parked-open"
      />
    </Section>
  );
}
