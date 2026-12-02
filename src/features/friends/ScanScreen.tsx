import { CameraView, useCameraPermissions, type BarcodeScanningResult } from 'expo-camera';
import { useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { AppState, View } from 'react-native';

import type { AppStateLike } from '@/data/foreground';
import { defaultPermissionsAdapter } from '@/features/permissions/usePermissionHealth';

import { TopBar } from '@/features/settings/parts';
import { friendInviteHref, parseAddLink, parseFriendInviteLink, profileHref } from '@/features/social/links';
import { Banner, Button, Screen, Text, useTheme } from '@/ui';

import { friendsCopy as copy } from './copy';

/** How long "not a RoadWise code" stays up before the same code may say it again. */
const REJECT_MS = 2_500;

/**
 * `/friends/scan`: the camera is asked for only here, when this screen opens. A code is read only
 * if it is exactly a friend invite link (`parseFriendInviteLink`: `roadwise://f/<code>`, or
 * `https://<link domain>/f/<code>`), which opens `/f/<code>` and adds that friend at once, or an
 * older `roadwise://add/<username>` code, which opens that driver's profile; anything else (another
 * URL, another app's code) is refused with one line and never opened. A camera that won't start says so in place of the
 * viewfinder. The permission is read again on every return to the front (`appState`: a test's
 * stand-in, React Native's by default).
 */
export function ScanScreen({ appState = AppState }: { appState?: AppStateLike }) {
  const th = useTheme();
  const router = useRouter();
  const [permission, requestPermission, getPermission] = useCameraPermissions();
  const [rejected, setRejected] = useState(false);
  const [cameraFailed, setCameraFailed] = useState(false);
  const done = useRef(false);
  const lastReject = useRef(0);

  // Ask once on arrival, only if the phone still can.
  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain && permission.status === 'undetermined') {
      void requestPermission();
    }
  }, [permission, requestPermission]);

  // Android keeps the app running when the camera is turned on in Settings, so without a fresh read
  // the screen would still say to turn it on. A read never prompts; a failed one keeps the last.
  useEffect(() => {
    const sub = appState.addEventListener('change', (state) => {
      if (state === 'active') void getPermission().catch(() => {});
    });
    return () => sub.remove();
  }, [appState, getPermission]);

  const onScan = (result: BarcodeScanningResult) => {
    if (done.current) return;
    const code = parseFriendInviteLink(result.data);
    if (code) {
      done.current = true;
      router.replace(friendInviteHref(code));
      return;
    }
    const username = parseAddLink(result.data);
    if (username) {
      done.current = true;
      router.replace(profileHref(username));
      return;
    }
    const now = Date.now();
    if (now - lastReject.current > REJECT_MS) {
      lastReject.current = now;
      setRejected(true);
    }
  };

  let body;
  if (!permission) {
    body = null;
  } else if (!permission.granted) {
    body = (
      <View style={{ gap: th.space.md }}>
        <Text variant="body">{permission.canAskAgain ? copy.cameraWhy : copy.cameraDenied}</Text>
        {permission.canAskAgain ? (
          <Button label={copy.allowCamera} icon="camera" onPress={() => void requestPermission()} testID="scan-allow" />
        ) : (
          <Button label={copy.openSettings} variant="secondary" onPress={() => void defaultPermissionsAdapter().openAppSettings().catch(() => {})} testID="scan-settings" />
        )}
      </View>
    );
  } else {
    body = (
      <View style={{ gap: th.space.md }}>
        <Text variant="body" tone="muted">
          {copy.scanBody}
        </Text>
        {cameraFailed ? (
          <Banner tone="warning" message={copy.noCamera} testID="scan-no-camera" />
        ) : (
          <View
            style={{ aspectRatio: 1, borderRadius: th.radius.card, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: '#000000' }}
            accessibilityLabel={copy.scanBody}
          >
            <CameraView
              style={{ flex: 1 }}
              facing="back"
              barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
              onBarcodeScanned={onScan}
              onMountError={() => setCameraFailed(true)}
              testID="scan-camera"
            />
          </View>
        )}
        {rejected ? <Banner tone="warning" message={copy.notOurs} testID="scan-rejected" /> : null}
      </View>
    );
  }

  return (
    <Screen scroll testID="scan-screen">
      <TopBar title={copy.scanTitle} />
      {body}
    </Screen>
  );
}
