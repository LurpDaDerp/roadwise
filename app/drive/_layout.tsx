import { Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { HudCrashed } from '@/features/drive/HudCrashed';
import { useNavigationBarInk } from '@/ui/systemBars';

/**
 * A driving screen that throws while drawing shows "Something went wrong" with one 64 pt Try again,
 * on the HUD's black, and the error goes to the crash sink. The drive keeps recording behind it.
 */
export { HudCrashed as ErrorBoundary };

/**
 * The driving screen. The root stack pushes this group as a card that slides up from the bottom,
 * with no swipe-back: a drive is left only through its own End control. The driving screen is true black whatever
 * the hour, so its status bar is always light, whatever the app's sky says elsewhere, and so are
 * Android's navigation bar buttons.
 */
export default function DriveLayout() {
  useNavigationBarInk('light');
  return (
    <>
      <StatusBar style="light" />
      <Stack screenOptions={{ headerShown: false, gestureEnabled: false, orientation: 'portrait' }}>
        <Stack.Screen name="index" options={{ orientation: 'all', animation: 'fade' }} />
      </Stack>
    </>
  );
}
