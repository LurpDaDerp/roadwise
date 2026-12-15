// Settings › Your car: pair the car whose Bluetooth or CarPlay (Android Auto on Android) is
// connected now (up to 3, family cars), see the paired ones and forget any. The output connected now
// is offered first; with several connected, each can be chosen. An output whose name reads like
// headphones or a hearing aid isn't listed at all (CarPlay and Android Auto always are). Nothing pairs without the
// tap; on Android 12+ the tap asks for Nearby devices first (`useCarLink`). "Only with my car"
// holds automatic drives until the paired car is connected (`useCarOnly`); it shows where the phone
// runs automatic drives, grayed out until a car is paired. "Name your car" gives each paired car
// the driver's own name (`carNames.ts`), used everywhere RoadWise names it.
import { Ionicons } from '@expo/vector-icons';
import { useEffect, useState } from 'react';
import { Pressable, TextInput, View } from 'react-native';

import type { CarLinkState, CarOutput, PairedCar } from '@drive-sense';
import { useDb } from '@/data/queries/context';
import { useAutoDrives } from '@/features/autoDrives/useAutoDrives';
import { ParkedSettingsRow } from '@/features/parked/ParkedCard';
import { Section, SwitchRow, TopBar } from '@/features/settings/parts';
import { Banner, Button, ListRow, Screen, Skeleton, Text, useFontScale, useTheme } from '@/ui';

import { CAR_NAME_MAX, carNameFor, loadCarNames, setCarName, useCarNames } from './carNames';
import { carCopy } from './copy';
import { canPair, CARS_MAX, isPaired, outputKind, outputName, preselect } from './model';
import { useCarLink } from './useCarLink';
import { useCarOnly } from './useCarOnly';

const copy = carCopy.screen;

/** One connected output as a choice: its name, its kind (and Paired), a tick when chosen. */
function OutputChoice({ output, paired, chosen, onPress, testID }: { output: CarOutput; paired: boolean; chosen: boolean; onPress: () => void; testID: string }) {
  const th = useTheme();
  const name = outputName(output);
  const detail = paired ? `${outputKind(output)} · ${copy.paired}` : outputKind(output);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked: chosen }}
      accessibilityLabel={`${name}, ${detail}`}
      onPress={onPress}
      testID={testID}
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
      <Ionicons name={output.type === 'carAudio' ? 'car-outline' : 'bluetooth-outline'} size={th.size.icon} color={th.colors.accent} accessible={false} />
      <View style={{ flex: 1 }}>
        <Text variant="body">{name}</Text>
        <Text variant="footnote" tone="muted">
          {detail}
        </Text>
      </View>
      {chosen ? <Ionicons name="checkmark" size={th.size.icon} color={th.colors.accent} accessible={false} /> : null}
    </Pressable>
  );
}

function CarLinkBody({ state: all, failed, onPair, onForget }: { state: CarLinkState; failed: boolean; onPair: (uid: string) => Promise<unknown>; onForget: (uid: string) => Promise<unknown> }) {
  const th = useTheme();
  // Only what could be a car shows as connected: headphones, earbuds or a hearing aid never do.
  const state: CarLinkState = { ...all, current: all.current.filter(canPair) };
  const [chosenUid, setChosenUid] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const chosen = preselect(state, chosenUid);
  const full = state.cars.length >= CARS_MAX;
  const chosenPaired = chosen !== null && isPaired(state, chosen.uid);
  const run = (work: Promise<unknown>) => {
    setBusy(true);
    void work.finally(() => setBusy(false));
  };

  return (
    <>
      <Section title={copy.now} testID="car-now">
        {state.current.length === 0 ? (
          <ListRow title={copy.nothing} subtitle={copy.nothingBody} testID="car-nothing" />
        ) : (
          state.current.map((o, i) => (
            <OutputChoice key={o.uid} output={o} paired={isPaired(state, o.uid)} chosen={chosen?.uid === o.uid} onPress={() => setChosenUid(o.uid)} testID={`car-output-${i}`} />
          ))
        )}
      </Section>
      {chosen !== null ? (
        <View style={{ gap: th.space.md }}>
          <Text variant="body" testID="car-ask">
            {chosenPaired ? copy.already(outputName(chosen)) : copy.ask(outputName(chosen))}
          </Text>
          {!chosenPaired && full ? <Banner tone="info" message={copy.full} testID="car-full" /> : null}
          {chosenPaired ? null : <Button label={copy.use} onPress={() => run(onPair(chosen.uid))} disabled={full} loading={busy} testID="car-use" />}
        </View>
      ) : null}
      {failed ? <Banner tone="danger" message={copy.failed} testID="car-failed" /> : null}
      {state.cars.length > 0 ? (
        <Section title={copy.cars} testID="car-paired">
          {state.cars.map((c, i) => {
            const name = outputName(c);
            const now = state.current.some((o) => o.uid === c.uid);
            return (
              <ListRow
                key={c.uid}
                title={name}
                subtitle={now ? copy.connected : outputKind(c)}
                trailing={<Button label={copy.forget} size="sm" variant="secondary" onPress={() => run(onForget(c.uid))} accessibilityHint={copy.forgetLabel(name)} testID={`car-forget-${i}`} />}
                accessibilityLabel={name}
                testID={`car-paired-${i}`}
              />
            );
          })}
        </Section>
      ) : null}
    </>
  );
}

/** One car's name field: the driver's name for it, the phone's name as the placeholder; saved as the field is left. */
function CarNameField({ car, label, testID }: { car: PairedCar; label: string | null; testID: string }) {
  const th = useTheme();
  const scale = useFontScale();
  const db = useDb();
  const stored = carNameFor(car.uid) ?? '';
  const [text, setText] = useState(stored);
  const phoneName = car.name.trim() !== '' ? car.name.trim() : carCopy.unnamed(car.type);
  const save = () => {
    if (text.trim() === stored) return;
    void setCarName(db, car.uid, text).catch(() => {});
  };
  return (
    <View style={{ gap: th.space.xs }}>
      {label !== null ? (
        <Text variant="footnote" tone="muted">
          {label}
        </Text>
      ) : null}
      <TextInput
        testID={testID}
        accessibilityLabel={label === null ? copy.name.title : `${copy.name.title}, ${label}`}
        value={text}
        onChangeText={setText}
        onBlur={save}
        onSubmitEditing={save}
        placeholder={phoneName}
        placeholderTextColor={th.colors.textSubtle}
        maxLength={CAR_NAME_MAX}
        autoCapitalize="words"
        autoCorrect={false}
        returnKeyType="done"
        allowFontScaling={false}
        style={{
          minHeight: 48 * scale,
          borderWidth: 1.5,
          borderColor: th.colors.borderStrong,
          borderRadius: th.radius.md,
          paddingHorizontal: th.space.md,
          backgroundColor: th.colors.surface,
          color: th.colors.text,
          fontSize: 17 * scale,
        }}
      />
    </View>
  );
}

/** "Name your car": a field per paired car (each labelled with the phone's name for it when there are several). */
function NameYourCar({ cars }: { cars: readonly PairedCar[] }) {
  const th = useTheme();
  const db = useDb();
  // Read again on every change, so a field shows a name loaded or saved since (its key holds the name).
  useCarNames();
  useEffect(() => {
    void loadCarNames(db);
  }, [db]);
  return (
    <View style={{ gap: th.space.sm }} testID="car-name">
      <Text variant="headline" accessibilityRole="header">
        {copy.name.title}
      </Text>
      {cars.map((c, i) => (
        <CarNameField key={`${c.uid}:${carNameFor(c.uid) ?? ''}`} car={c} label={cars.length > 1 ? (c.name.trim() !== '' ? c.name.trim() : carCopy.unnamed(c.type)) : null} testID={`car-name-${i}`} />
      ))}
    </View>
  );
}

/** "Only with my car": grayed out, and off, until a car is paired. */
function CarOnlyRow({ pairedCars }: { pairedCars: number | null }) {
  const carOnly = useCarOnly(pairedCars);
  return (
    <Section testID="car-only">
      <SwitchRow
        icon="link-outline"
        title={copy.carOnly.title}
        subtitle={carOnly.disabled ? copy.carOnly.noCar : copy.carOnly.hint}
        value={carOnly.value}
        onValueChange={carOnly.flip}
        disabled={carOnly.disabled}
        testID="car-only-switch"
      />
    </Section>
  );
}

/** `/settings/car`: Your car. */
export function CarScreen() {
  const link = useCarLink({ askIfPaired: true });
  const { view } = link;
  // A phone that can't run automatic drives (no detector, Android without Play services) has nothing to hold.
  const auto = useAutoDrives();
  return (
    <Screen scroll testID="car-screen">
      <TopBar title={copy.title} />
      <Text variant="body" tone="muted">
        {copy.intro}
      </Text>
      <ParkedSettingsRow />
      {view.status === 'loading' ? <Skeleton width="100%" height={56} /> : null}
      {view.status === 'ready' ? <CarLinkBody state={view.state} failed={link.failed} onPair={link.pair} onForget={link.forget} /> : null}
      {view.status === 'ready' && view.state.cars.length > 0 ? <NameYourCar cars={view.state.cars} /> : null}
      {view.status === 'ready' && auto.state !== 'unsupported' ? <CarOnlyRow pairedCars={view.state.cars.length} /> : null}
      <Text variant="footnote" tone="muted" testID="car-note">
        {copy.note}
      </Text>
    </Screen>
  );
}
