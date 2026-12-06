// The update alert: when RoadWise is opened and the installed build is older than the App Store's,
// a system alert ("Update available") offers Update, which opens RoadWise's App Store page, and
// Not now. An open is a launch into the front, or coming back to the front after OPEN_GAP_MS or
// more in the background (a quick switch to another app and back is not an open). Each open asks
// once; Not now waits for the next open.
//
// Never during a drive or on the driving screen, and never over the forced-update screen: that open
// is skipped, and the next one asks again. iPhone only: RoadWise is not on Google Play, so Android
// has no store version to compare. JS only: the installed version comes from expo-application,
// which every store build already carries.
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Application from 'expo-application';
import { usePathname } from 'expo-router';
import { useEffect, useRef } from 'react';
import { Alert, AppState, Linking, Platform } from 'react-native';

import { useDrive } from '@/drive/useDrive';
import { DRIVE_SCREEN } from '@/features/drive/hudCopy';

import { appUpdateCopy } from './copy';
import {
  isOutdated,
  OPEN_GAP_MS,
  PROMPT_DELAY_MS,
  regionOf,
  storeLinks,
  storeRelease,
  type FetchFn,
  type KeyValueStore,
} from './storeVersion';

const UPDATE_REQUIRED_SCREEN = '/update-required';

export interface AppUpdateDeps {
  /** Off in development builds and on Android. */
  enabled: boolean;
  installedVersion: string | null;
  bundleId: string | null;
  country: string;
  fetch: FetchFn;
  storage: KeyValueStore;
  now: () => number;
  /** The wait after an open before the alert (PROMPT_DELAY_MS). */
  delayMs: number;
}

function deviceLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

function defaultDeps(): AppUpdateDeps {
  return {
    enabled: Platform.OS === 'ios' && !__DEV__,
    installedVersion: Application.nativeApplicationVersion,
    bundleId: Application.applicationId,
    country: regionOf(deviceLocale()),
    fetch: (url, init) => fetch(url, init),
    storage: AsyncStorage,
    now: Date.now,
    delayMs: PROMPT_DELAY_MS,
  };
}

async function openStore(appId: string): Promise<void> {
  const [app, web] = storeLinks(appId);
  try {
    await Linking.openURL(app);
  } catch {
    await Linking.openURL(web).catch(() => {});
  }
}

export function AppUpdatePrompt({ deps: overrides }: { deps?: Partial<AppUpdateDeps> } = {}) {
  const pathname = usePathname();
  const recording = useDrive((s) => s.status === 'recording');
  const blocked = useRef(false);
  useEffect(() => {
    blocked.current = recording || pathname === DRIVE_SCREEN || pathname === UPDATE_REQUIRED_SCREEN;
  }, [recording, pathname]);
  const depsRef = useRef<AppUpdateDeps>({ ...defaultDeps(), ...overrides });

  useEffect(() => {
    const deps = depsRef.current;
    const { installedVersion, bundleId } = deps;
    if (!deps.enabled || !installedVersion || !bundleId) return;
    let cancelled = false;
    let showing = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A launch straight into the background (a drive waking RoadWise) makes the first time in
    // front an open, however soon it comes.
    let behindSince: number | null = AppState.currentState === 'background' ? Number.NEGATIVE_INFINITY : null;

    const check = async () => {
      if (showing || blocked.current) return;
      const release = await storeRelease({ ...deps, bundleId });
      if (cancelled || showing || blocked.current || AppState.currentState === 'background') return;
      if (!release || !isOutdated(installedVersion, release.version)) return;
      showing = true;
      const done = () => {
        showing = false;
      };
      Alert.alert(
        appUpdateCopy.title,
        appUpdateCopy.message,
        [
          { text: appUpdateCopy.notNow, style: 'cancel', onPress: done },
          {
            text: appUpdateCopy.update,
            isPreferred: true,
            onPress: () => {
              done();
              void openStore(release.appId);
            },
          },
        ],
        { cancelable: true, onDismiss: done }
      );
    };

    const opened = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void check(), deps.delayMs);
    };

    if (behindSince === null) opened();
    const sub = AppState.addEventListener('change', (next) => {
      if (next === 'background') {
        behindSince = deps.now();
        clearTimeout(timer);
        return;
      }
      if (next !== 'active' || behindSince === null) return;
      const away = deps.now() - behindSince;
      behindSince = null;
      if (away >= OPEN_GAP_MS) opened();
    });
    return () => {
      cancelled = true;
      clearTimeout(timer);
      sub.remove();
    };
  }, []);

  return null;
}
