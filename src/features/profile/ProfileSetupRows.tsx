import { useRouter } from 'expo-router';
import { Platform } from 'react-native';

import { dashcamStatus } from '@/dashcam/ui/status';
import { useDashcamSelector } from '@/dashcam/ui/useDashcam';
import { useAutoDrives } from '@/features/autoDrives/useAutoDrives';
import { CarSettingRow } from '@/features/carLink/CarSettingRow';
import { useEmergencyContacts } from '@/features/emergency/useEmergencyContacts';
import { usePlaces } from '@/features/places/usePlaces';
import { settingsCopy } from '@/features/settings/copy';
import { LinkRow } from '@/features/settings/parts';
import { SETTINGS_HREFS } from '@/features/settings/routes';

const copy = settingsCopy.root;

/**
 * Profile's rows for what the driver sets up around their drives: Your car (the paired cars' names),
 * DashPal (its status), Places and Emergency contacts (their names). Your car shows where the phone
 * runs automatic drives, and always on Android, where the car link works without them (a phone
 * without Google Play services still pairs a car for its Start drives).
 */
export function ProfileSetupRows() {
  const router = useRouter();
  const auto = useAutoDrives();
  const { places } = usePlaces();
  const { contacts } = useEmergencyContacts();
  // Only the row's status: Profile is not drawn again for each DashPal STATUS (its fps, temperature, time).
  const dashcam = useDashcamSelector(dashcamStatus);
  return (
    <>
      {auto.state !== 'unsupported' || Platform.OS === 'android' ? <CarSettingRow testID="profile-car" /> : null}
      <LinkRow icon="videocam-outline" title={copy.dashcam.title} subtitle={dashcam.label} onPress={() => router.push(SETTINGS_HREFS.dashcam)} testID="profile-dashcam" />
      <LinkRow
        icon="home-outline"
        title={copy.places.title}
        subtitle={copy.places.subtitle((places ?? []).map((p) => p.name))}
        onPress={() => router.push(SETTINGS_HREFS.places)}
        testID="profile-places"
      />
      <LinkRow
        icon="call-outline"
        title={copy.emergency.title}
        subtitle={copy.emergency.subtitle((contacts ?? []).map((c) => c.name))}
        onPress={() => router.push(SETTINGS_HREFS.emergency)}
        testID="profile-emergency"
      />
    </>
  );
}
