import { useRouter } from 'expo-router';

import { carCopy } from '@/features/carLink/copy';
import { useCarLink } from '@/features/carLink/useCarLink';
import { useCarOnly } from '@/features/carLink/useCarOnly';
import { Screen } from '@/ui';

import { settingsCopy } from './copy';
import { LinkRow, Section, SwitchRow, TopBar } from './parts';
import { SETTINGS_HREFS } from './routes';
import { useAutoDrivesSwitch } from './SettingsScreen';

const copy = settingsCopy.root.autoDrives;

/**
 * `/settings/auto-drives`: Automatic drives (iPhone and Android). The switch (this phone's own, on
 * until switched off) says whether drives start on their own; while it is on but the phone still has
 * to allow something, a row under it opens Settings › Permissions. Switching it off mid-drive lets
 * that drive finish; the Start drive swipe works either way. "Only with my car" is the same stored
 * choice as on Settings › Your car (`useCarOnly`, read again each time either screen comes into
 * focus): grayed out while automatic drives are off or no car is paired.
 */
export function AutoDrivesScreen() {
  const router = useRouter();
  const auto = useAutoDrivesSwitch();
  const { view } = useCarLink();
  const pairedCars = view.status === 'ready' ? view.state.cars.length : null;
  const carOnly = useCarOnly(pairedCars);
  const autoOn = auto.value;
  return (
    <Screen scroll testID="auto-drives-screen">
      <TopBar title={copy.title} />
      <Section>
        {auto.visible ? (
          <SwitchRow
            icon="car-sport-outline"
            title={copy.title}
            subtitle={auto.line ?? undefined}
            value={auto.value}
            onValueChange={auto.flip}
            testID="auto-drives-switch"
          />
        ) : null}
        {auto.visible && auto.needsFix ? (
          <LinkRow icon="shield-checkmark-outline" title={copy.fix} onPress={() => router.push(SETTINGS_HREFS.permissions)} testID="auto-drives-fix" />
        ) : null}
        {view.status !== 'unsupported' ? (
          <SwitchRow
            icon="link-outline"
            title={carCopy.screen.carOnly.title}
            subtitle={!autoOn ? copy.carOnlyOff : carOnly.disabled ? carCopy.screen.carOnly.noCar : carCopy.screen.carOnly.hint}
            value={carOnly.value}
            onValueChange={(next) => {
              if (autoOn) carOnly.flip(next);
            }}
            disabled={!autoOn || carOnly.disabled}
            testID="auto-drives-car-only"
          />
        ) : null}
      </Section>
    </Screen>
  );
}
