import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, View } from 'react-native';

import { createSettingsRepo } from '@/data/db/settings';
import { useDb } from '@/data/queries/context';
import { useMySummary } from '@/data/server/summary';
import { setAutoDrivesEnabled, useAutoDrives, type AutoDrives } from '@/features/autoDrives/useAutoDrives';
import { NavAppSettingRow } from '@/features/navigation/NavAppSettingRow';
import { PermitSettingRow } from '@/features/permit/PermitSettingRow';
import { Banner, Card, ListRow, Screen, SegmentedControl, Sheet, Text, ToggleRow, useTheme } from '@/ui';
import { LegalLinks } from '@/features/auth/LegalLinks';
import { appearance as appAppearance, APPEARANCE_CHOICES, useAppearance, type AppearanceStore } from '@/ui/appearance';

import { settingsCopy } from './copy';
import { DataCredits } from './DataCredits';

import { readUnits, writeUnits, type Units } from './localPrefs';
import { LinkRow, RowIcon, Section, TopBar } from './parts';
import { readZones } from './privacyZones';
import { SETTINGS_HREFS } from './routes';
import { useProfileEdit, type ProfileFields } from './useProfileEdit';

const copy = settingsCopy.root;

/**
 * The Automatic drives switch's line: on, switched off, or on with the first thing it still needs,
 * in this phone's names (`platform`, default this phone's). Null: no line (not read yet).
 */
export function autoDrivesLine(a: AutoDrives, platform: 'ios' | 'android' = Platform.OS === 'android' ? 'android' : 'ios'): string | null {
  if (a.state === 'on') return copy.autoDrives.on;
  if (a.state === 'disabled') return copy.autoDrives.disabled;
  if (a.state === 'off' && a.missing[0]) return copy.autoDrives.needs((platform === 'android' ? copy.autoDrives.whatAndroid : copy.autoDrives.what)[a.missing[0]]);
  return null;
}

/** Whether the switch shows: a reading of a phone that runs automatic drives (its drive detector answered). */
const autoDrivesKnown = (a: AutoDrives): boolean => a.state === 'on' || a.state === 'off' || a.state === 'disabled';

/**
 * The Automatic drives switch: what the native status says, with the driver's flip shown at once
 * while it is stored and the status read again. Once shown it stays through an `unknown` reading
 * (switched back on before arming has caught up), so the switch never vanishes under a finger.
 */
export function useAutoDrivesSwitch() {
  const auto = useAutoDrives();
  const [wanted, setWanted] = useState<boolean | null>(null);
  const [seen, setSeen] = useState(false);
  const flips = useRef(0);
  const known = autoDrivesKnown(auto);
  // Kept from the render that first knew it (React's adjust-state-while-rendering pattern).
  if (known && !seen) setSeen(true);
  const shown: AutoDrives = wanted === false ? { state: 'disabled' } : wanted === true && auto.state === 'disabled' ? { state: 'unknown' } : auto;
  const flip = useCallback((next: boolean) => {
    const mine = ++flips.current;
    setWanted(next);
    void setAutoDrivesEnabled(next).finally(() => {
      // Only the last flip settles the switch back onto the status.
      if (flips.current === mine) setWanted(null);
    });
  }, []);
  return {
    visible: known || (seen && auto.state === 'unknown'),
    value: wanted ?? auto.state !== 'disabled',
    line: autoDrivesLine(shown),
    // While switched on and something is missing: the way to allow it.
    needsFix: shown.state === 'off' && shown.missing.length > 0,
    flip,
  };
}

/** The sharing switches of Settings › Privacy, in order (friends always see the Safety Rating, the category scores and the distance). */
const SHARING = [
  { field: 'share_achievements', copy: copy.sharing.achievements, testID: 'settings-share-achievements' },
  { field: 'share_stats', copy: copy.sharing.stats, testID: 'settings-share-stats' },
] as const satisfies readonly { field: keyof ProfileFields; copy: { title: string; subtitle: string }; testID: string }[];

const UNIT_SEGMENTS = [
  { value: 'mi' as const, label: 'Miles' },
  { value: 'km' as const, label: 'Kilometers' },
];

/** A labelled segmented control inside a settings card. */
function SegmentRow<V extends string>({
  title,
  value,
  segments,
  onChange,
  testID,
}: {
  title: string;
  value: V | null;
  segments: readonly { value: V; label: string }[];
  onChange: (v: V) => void;
  testID?: string;
}) {
  const th = useTheme();
  return (
    <View style={{ gap: th.space.sm, paddingVertical: th.space.md, paddingHorizontal: th.space.lg }}>
      <Text variant="body">{title}</Text>
      <SegmentedControl
        segments={segments}
        value={(value ?? segments[0]!.value) as V}
        onChange={onChange}
        accessibilityLabel={title}
        testID={testID}
      />
    </View>
  );
}

/** One choice in a sheet of radio rows: its label, an optional line under it, and a tick when chosen. */
function RadioRow({ label, detail, chosen, onPress }: { label: string; detail?: string; chosen: boolean; onPress: () => void }) {
  const th = useTheme();
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={label}
      accessibilityHint={detail}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: th.size.touch,
        flexDirection: 'row',
        alignItems: 'center',
        gap: th.space.md,
        paddingHorizontal: th.space.lg,
        paddingVertical: th.space.sm,
        backgroundColor: pressed ? th.colors.surfaceRaised : 'transparent',
      })}
    >
      <View style={{ flex: 1 }}>
        <Text variant="body">{label}</Text>
        {detail ? (
          <Text variant="footnote" tone="muted">
            {detail}
          </Text>
        ) : null}
      </View>
      {chosen ? <Ionicons name="checkmark" size={th.size.icon} color={th.colors.accent} /> : null}
    </Pressable>
  );
}

/**
 * `/settings`: everything a driver tunes, grouped by what it touches: the drive, privacy and what
 * friends see, you, notifications. Every control saves as it changes; there is no Save button.
 * Appearance is this phone's own (`src/ui/appearance.ts`): it lands at once and is never uploaded.
 * Where the phone runs automatic drives (an iPhone, or an Android phone with its drive detector),
 * Automatic drives is a row that says whether drives start on their own and opens Settings ›
 * Automatic drives (`AutoDrivesScreen`), where its switches are.
 */
export function SettingsScreen({ deps = {} }: { deps?: { appearance?: AppearanceStore } }) {
  const router = useRouter();
  const th = useTheme();
  const db = useDb();
  const settings = useMemo(() => createSettingsRepo(db), [db]);
  const summary = useMySummary();
  const profile = summary.data?.profile;
  const edit = useProfileEdit();
  const auto = useAutoDrivesSwitch();

  const [units, setUnits] = useState<Units | null>(null);
  const [zoneCount, setZoneCount] = useState(0);
  const [lookSheet, setLookSheet] = useState(false);
  const looks = deps.appearance ?? appAppearance;
  const look = useAppearance(looks).choice;

  // Read on every focus, so a zone added a screen deeper shows in the count on the way back.
  useFocusEffect(
    useCallback(() => {
      let live = true;
      void Promise.all([readUnits(settings), readZones(settings)])
        .then(([u, z]) => {
          if (!live) return;
          setUnits(u);
          setZoneCount(z.length);
        })
        .catch(() => {});
      return () => {
        live = false;
      };
    }, [settings])
  );

  // The local mirror follows the server: written only once `update_profile` has taken the change.
  // A tap on the units already saved (or being saved) writes nothing; checked against the server's
  // value, not the mirror, so a tap before the summary loads still saves.
  const onUnits = async (next: Units) => {
    if (next === edit.value('units', profile?.units)) {
      edit.clearError();
      return;
    }
    if (!(await edit.save('units', next))) return;
    setUnits(next);
    await writeUnits(settings, next).catch(() => {});
  };

  // Another device changed units: bring this phone's mirror (offline display) in line. Only a new
  // server value is applied, and never while this screen shows a units save the summary does not
  // have yet, so a stale summary (its refetch failed) cannot put the old units back.
  const serverUnits = profile?.units;
  const lastServerUnits = useRef<Units | undefined>(undefined);
  const unitsAhead = serverUnits !== undefined && edit.value('units', serverUnits) !== serverUnits;
  useEffect(() => {
    if (!serverUnits || units === null || unitsAhead || serverUnits === lastServerUnits.current) return;
    lastServerUnits.current = serverUnits;
    if (serverUnits === units) return;
    void writeUnits(settings, serverUnits)
      .then(() => setUnits(serverUnits))
      .catch(() => {});
  }, [serverUnits, units, unitsAhead, settings]);

  const shownUnits = edit.value('units', profile?.units) ?? units;

  return (
    <Screen scroll testID="settings-screen">
      <TopBar title={settingsCopy.title} />
      {edit.error ? <Banner tone="danger" message={copy.saveError} testID="settings-save-error" /> : null}

      <Section title={copy.driving}>
        {auto.visible ? (
          <LinkRow
            icon="car-sport-outline"
            title={copy.autoDrives.title}
            subtitle={auto.line ?? undefined}
            onPress={() => router.push(SETTINGS_HREFS.autoDrives)}
            testID="settings-auto-drives"
          />
        ) : null}
        <LinkRow icon="volume-high-outline" title={copy.alerts.title} subtitle={copy.alerts.subtitle} onPress={() => router.push(SETTINGS_HREFS.alerts)} testID="settings-alerts" />
        <NavAppSettingRow db={db} />
        <PermitSettingRow />
        <LinkRow icon="shield-checkmark-outline" title={copy.permissions.title} subtitle={copy.permissions.subtitle} onPress={() => router.push(SETTINGS_HREFS.permissions)} testID="settings-permissions" />
      </Section>

      <Section title={copy.privacy} footer={copy.privacyFooter}>
        <LinkRow icon="location-outline" title={copy.zones.title} subtitle={copy.zones.subtitle(zoneCount)} onPress={() => router.push(SETTINGS_HREFS.privacyZones)} testID="settings-zones" />
        {SHARING.map((row) => (
          <ToggleRow
            key={row.field}
            title={row.copy.title}
            subtitle={row.copy.subtitle}
            value={edit.value(row.field, profile?.[row.field]) === true}
            onValueChange={(next) => void edit.save(row.field, next)}
            disabled={profile === undefined}
            testID={row.testID}
          />
        ))}
        <LinkRow icon="map-outline" title={copy.heatmap.title} subtitle={copy.heatmap.subtitle} onPress={() => router.push(SETTINGS_HREFS.heatmap)} testID="settings-heatmap" />
      </Section>

      <Section>
        <SegmentRow<Units> title={copy.units} value={shownUnits} segments={UNIT_SEGMENTS} onChange={(v) => void onUnits(v)} testID="settings-units" />
        <ListRow
          title={copy.appearance.title}
          subtitle={copy.appearance.options[look].label}
          leading={<RowIcon name="contrast-outline" />}
          onPress={() => setLookSheet(true)}
          testID="settings-appearance"
        />
      </Section>

      <Section>
        <LinkRow icon="notifications-outline" title={copy.notifications.title} subtitle={copy.notifications.subtitle} onPress={() => router.push(SETTINGS_HREFS.notifications)} testID="settings-notifications" />
      </Section>

      <DataCredits />

      {/* The Terms and the Privacy Policy, last on the page, styled as on the sign-in screen. */}
      <LegalLinks />

      <Sheet visible={lookSheet} onClose={() => setLookSheet(false)} title={copy.appearance.sheetTitle} scroll testID="settings-appearance-sheet">
        <View style={{ gap: th.space.sm }}>
          <Card padded={false}>
            {APPEARANCE_CHOICES.map((choice) => (
              <RadioRow
                key={choice}
                label={copy.appearance.options[choice].label}
                detail={copy.appearance.options[choice].detail}
                chosen={look === choice}
                onPress={() => {
                  setLookSheet(false);
                  looks.set(choice);
                }}
              />
            ))}
          </Card>
          <Text variant="footnote" tone="muted">
            {copy.appearance.footer}
          </Text>
        </View>
      </Sheet>
    </Screen>
  );
}
