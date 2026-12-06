import { QueryClientProvider } from '@tanstack/react-query';
import { Stack } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { useColorScheme } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { endSession, flushBeforeSignOut, type AppRuntime } from '@/boot/bootstrap';
import { hasDriverData, readDeviceOwner, wipeForSignOut } from '@/boot/device';
import { AppCrashed } from '@/boot/AppCrashed';
import { BootstrapFailed } from '@/boot/BootstrapFailed';
import { runtimeController } from '@/boot/controller';
import { watchDeviceOwner } from '@/boot/ownerWatch';
import { SwitchingAccounts } from '@/boot/SwitchingAccounts';
import { DashpalPromptHost } from '@/dashcam/ui/PromptHost';
import { createSettingsRepo } from '@/data/db/settings';
import { DeviceHost } from '@/data/devices/DeviceHost';
import { readInstallId } from '@/data/devices/installId';
import { releaseDevice } from '@/data/devices/register';
import { callRpc } from '@/data/server/rpc';
import { DataProvider } from '@/data/queries';
import { supabase } from '@/data/supabase/client';
import { registerAfterSignOut, registerBeforeSignOut, SessionProvider } from '@/data/supabase/session';
import { setDisplayLook } from '@/drive/displayLook';
import { DriveProvider } from '@/drive/DriveProvider';
import { AppUpdatePrompt } from '@/features/appUpdate/AppUpdatePrompt';
import { AuthGate } from '@/features/auth/AuthGate';
import { clearHomeNotice, showHomeNotice } from '@/features/home/homeNotice';
import { LockoutGate } from '@/features/drive/LockoutGate';
import { NotificationsHost } from '@/features/notifications';
import { withCrashReporting } from '@/lib/crashReport';
import { syncNotificationPrefs } from '@/features/settings/notifications/sync';
import { ThemeProvider } from '@/ui';
import { appearance, useAppearance, type AppearanceChoice } from '@/ui/appearance';
import { lookFor } from '@/ui/sky/look';
import { plainBundle, skyBundle } from '@/ui/sky/palette';
import { appSkyPorts } from '@/ui/sky/ports';
import { SkyChrome } from '@/ui/sky/SkyChrome';
import { useSkyMood } from '@/ui/sky/useSkyMood';
import { FONT_WAIT_MS, shouldRender, useAppFonts } from '@/ui/fonts';

// Hold the splash until the app's faces (Barlow Semi Condensed, src/ui/fonts.ts) are in memory: the
// first frame of RoadWise has to be printed in them, not in the platform sans it would otherwise
// fall back to for one flash.
void SplashScreen.preventAutoHideAsync().catch(() => {
  // The splash is already hidden (a fast reload). Nothing to hold.
});

// Settings › Appearance is read behind the splash too, so the first frame already wears the
// driver's look (a failed or slow read gives Adaptive).
void appearance.load();

const controller = runtimeController;

/**
 * A screen that throws while drawing shows a calm "Something went wrong" with Try again instead of
 * a blank app, and the error goes to the crash sink (`src/lib/crashReport.ts`). The driving screen
 * has its own (`app/drive/_layout.tsx`).
 */
export { AppCrashed as ErrorBoundary };

/**
 * The theme every tree of the root wears, from the phone's Appearance choice: the sky (Adaptive),
 * a pinned static look (Light, Dark), or the static look for the phone's own scheme (System, which
 * also hands the keyboard, alerts and maps back to the phone's setting). The outermost element of
 * the root on every branch, splash included, and the holder of the sky's own state (the mood, the
 * phone's scheme): a change of sky re-renders the theme and what wears it, never the root and the
 * providers under it.
 */
function RootTheme({ choice, loaded, children }: { choice: AppearanceChoice; loaded: boolean; children: ReactNode }) {
  // The sky the theme wears under Adaptive: the sun at the phone's last known position and the
  // weather there. Read behind the splash once the stored choice is known (the splash waits for it),
  // so the first frame already has it. Until then, and under a static look, it is off: no position
  // read and no weather request for the sky (the choice the store holds before its read is only
  // the default, not the driver's).
  const mood = useSkyMood(appSkyPorts, { enabled: loaded && choice === 'adaptive' });
  // Under System, the phone's own scheme (the override is handed back, so this reads the phone's).
  const phoneScheme = useColorScheme() === 'dark' ? 'dark' : 'light';
  const staticScheme = choice === 'light' || choice === 'dark' ? choice : phoneScheme;
  // The Live Activity and the Android drive notification wear the same look (`src/drive/displayLook.ts`),
  // from the moment the choice is known. A static look also says day or night, so the lock screen's
  // speeding tint takes the driving screen's palette; under Adaptive the host reads the sun at the car.
  useEffect(() => {
    if (!loaded) return;
    if (choice === 'adaptive') setDisplayLook(lookFor(skyBundle(mood)));
    else setDisplayLook({ ...lookFor(plainBundle(staticScheme)), night: staticScheme === 'dark' });
  }, [loaded, choice, mood, staticScheme]);
  return (
    <ThemeProvider mood={choice === 'adaptive' ? mood : null} scheme={choice === 'light' || choice === 'dark' ? choice : undefined}>
      {/* Behind the splash nothing is drawn, so no scheme is forced on the phone yet. */}
      {children === null ? null : <SkyChrome followSystem={choice === 'system'} />}
      {children}
    </ThemeProvider>
  );
}

/**
 * M4's runtime-bound hosts (Task 18), inside the data, query, drive and session providers:
 * - `DeviceHost`: the device row, the permission report and the push token; on each foreground it
 *   syncs the notification preferences (T7). No `subscribeDrive`: the runtime is the one drive-state
 *   reporter (T10 r2, H2).
 * - `NotificationsHost`: the app's only notification handler and response listener (rev1: C1).
 *   Foreground banners stay hidden for the whole of a drive, not only while recording (T5 review).
 *   U3's summary notifier stays attached by the runtime itself (bootstrap), not here. A tap on the
 *   iPhone's recording note or a recap held mid-drive opens the driving screen
 *   only while the engine records (`isDriveRecording`, never while a drive only finalizes); no tap
 *   starts a drive. A tap on "Are you driving?" stops its drive as "Not driving?" does
 *   (`onPassengerCheck`), only while that drive records and "Not driving?" can still be used.
 */
function RuntimeHosts({ runtime, ready }: { runtime: AppRuntime; ready: boolean }) {
  const host = runtime.drive;
  const isBusy = useCallback(() => host.isBusy(), [host]);
  const isDriveRecording = useCallback(() => host.snapshot().status === 'recording', [host]);
  const subscribeBusy = useCallback((listener: () => void) => host.subscribe(() => listener()), [host]);
  const onForeground = useCallback(
    (userId: string) => syncNotificationPrefs(userId, { db: runtime.db }),
    [runtime]
  );
  // "Are you driving?" tapped: the same as the driving screen's "Not driving?" when that drive is the
  // one recording (Home says it won't count, then the drive goes; refused: the line comes down).
  const onPassengerCheck = useCallback(
    async (clientTripId: string) => {
      const s = host.snapshot();
      if (s.status !== 'recording' || s.clientTripId !== clientTripId || !s.notDrivingAvailable) return;
      showHomeNotice('notDriving');
      let ok = false;
      try {
        ok = await host.cancelDrive();
      } catch {
        ok = false;
      }
      if (!ok) clearHomeNotice();
    },
    [host]
  );
  return (
    <>
      <DeviceHost onForeground={onForeground} />
      <NotificationsHost isRecording={isBusy} isDriveRecording={isDriveRecording} isBusy={isBusy} subscribeBusy={subscribeBusy} ready={ready} onPassengerCheck={onPassengerCheck} />
    </>
  );
}

function RootLayout() {
  const { loaded, error } = useAppFonts();
  const { choice, loaded: appearanceLoaded } = useAppearance();
  const [timedOut, setTimedOut] = useState(false);
  // The record: SQLite opened and migrated, the interrupted drive recovered or adopted, the drive
  // host started, the sync runner started (`src/boot/bootstrap.ts`). The controller owns it: the
  // same launch `index.ts` began eagerly (a background wake needs no screen to start the engine),
  // memoised per generation, and rebuilt on a handover (`src/boot/controller.ts`). A failure keeps
  // its error while a retry runs, so the retry can show its progress without blanking the screen.
  const state = useSyncExternalStore(controller.subscribe, controller.state);
  const runtime = state.runtime;

  useEffect(() => {
    void controller.ensureRuntime().catch(() => {
      // Shown from the controller's state, with its retry.
    });
  }, []);

  // A sign-in by someone other than this device's owner. The runtime cannot be cleaned in place —
  // the query cache holds the last driver's rows and the runner may be draining them — so the
  // whole thing is dropped and built again, and the new launch's `identity` stage wipes. An open
  // drive is ended first and queued under the previous owner, then removed by that wipe (M2 open
  // decision 2: the known trade, not a rescue). The old runtime leaves the tree at once
  // (`switching`), so nobody reads a row of it meanwhile.
  // The watch names the new driver, and the rebuild wipes on that uid with no session read: a slow
  // session can never make a handover mount the previous driver's database (H2 I-1 a).
  const handover = useCallback((uid: string) => {
    void controller.rebuild({ expectedUid: uid }).catch(() => {});
  }, []);

  // A face that never resolves — no network on a cold install, a corrupt cache — must cost the
  // driver one beat, not the app. After that the platform faces carry the first frame.
  useEffect(() => {
    const timer = setTimeout(() => setTimedOut(true), FONT_WAIT_MS);
    return () => clearTimeout(timer);
  }, []);

  // Bound to the runtime, so a rebuild replaces the watch with the new one's rather than stacking
  // a second: the cleanup unsubscribes before the next effect subscribes.
  // A sign-in by the owner (or the first sign-in on an empty phone) keeps this runtime, so what a
  // launch would have done for them runs now: their drives are restored from the server (a fresh
  // install, or a sign-out that emptied the phone) and the uploads that waited for a session go,
  // without waiting for a relaunch or the next foreground.
  useEffect(() => {
    if (runtime === null) return;
    const onOwnerSignIn = () => {
      void controller.foregroundJobs()?.runNow();
      void runtime.runner.signedIn().catch(() => {});
    };
    return watchDeviceOwner(runtime.db, { supabase, onHandover: handover, onOwnerSignIn });
  }, [runtime, handover]);

  // A session end — the driver's sign-out (forced or with uploads still owed), or one they did not
  // start (a revoked or expired token) — disarms automatic drives and stops recording: an open
  // drive is finalized under the owner first (`endSession`). A sign-in by this device's owner (or
  // the first sign-in on an empty phone) lets Start Drive work again in this process (a host
  // launched signed out refuses `start()` until told) and, on iPhone, takes in the drives native
  // recorded meanwhile. Automatic drives are armed by the foreground jobs (`autoDetectSync`), not
  // here. A different driver is a handover: `watchDeviceOwner` rebuilds, and the new launch's wipe
  // discards what native kept.
  useEffect(() => {
    if (runtime === null) return;
    let live = true;
    const { data } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        void endSession(runtime);
        return;
      }
      if (!session || (event !== 'SIGNED_IN' && event !== 'INITIAL_SESSION')) return;
      const uid = session.user.id;
      void (async () => {
        const owner = await readDeviceOwner(runtime.db);
        if (!live) return;
        if (owner === uid || (owner === null && !(await hasDriverData(runtime.db)))) {
          await runtime.drive.signedInAgain({ initial: event === 'INITIAL_SESSION' });
        }
      })().catch(() => {});
    });
    return () => {
      live = false;
      data.subscription.unsubscribe();
    };
  }, [runtime]);

  // Before the session ends at sign-out (inside the sign-out's 2 s budget) the server forgets this
  // install's push token. Once it has really ended (never when Supabase could not end it, offline
  // with an expired token) and with nothing left to upload, the driver's drives and privacy zones
  // leave the phone. Both read what they need at task start and never hold the sign-out.
  useEffect(() => {
    if (runtime === null) return;
    const settings = createSettingsRepo(runtime.db);
    const offRelease = registerBeforeSignOut(async () => {
      const deviceId = await readInstallId(settings);
      await releaseDevice({ rpc: callRpc, settings, deviceId });
    });
    const offWipe = registerAfterSignOut(async () => {
      if ((await runtime.runner.owed()) === 0) await wipeForSignOut(runtime.db);
    });
    return () => {
      offRelease();
      offWipe();
    };
  }, [runtime]);

  const fontsReady = shouldRender({ loaded, error, timedOut });
  const ready =
    fontsReady &&
    appearanceLoaded &&
    (runtime !== null || state.error !== null || state.status === 'switching');

  // Sign-out drains what this device still owes while the session can.
  const flush = useCallback(
    () =>
      runtime === null
        ? // Unknown is never zero (H2 M-1): the sign-out flow asks rather than assumes.
          Promise.reject(new Error('no runtime to flush'))
        : flushBeforeSignOut(runtime),
    [runtime]
  );
  // Sign-out ends and finalizes an open drive under this driver.
  const recording = useMemo(
    () =>
      runtime === null
        ? undefined
        : {
            // Recording stops: the open drive is finalized under this driver first.
            stop: () => runtime.drive.suspendForSignOut(),
            resume: () => runtime.drive.resumeAfterSignIn(),
          },
    [runtime]
  );
  useEffect(() => {
    if (ready) void SplashScreen.hideAsync().catch(() => {});
  }, [ready]);

  if (!ready) return <RootTheme choice={choice} loaded={appearanceLoaded}>{null}</RootTheme>;

  if (state.status === 'switching') {
    return (
      <RootTheme choice={choice} loaded={appearanceLoaded}>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <SafeAreaProvider>
            <SwitchingAccounts />
          </SafeAreaProvider>
        </GestureHandlerRootView>
      </RootTheme>
    );
  }

  if (runtime === null) {
    return (
      <RootTheme choice={choice} loaded={appearanceLoaded}>
        <GestureHandlerRootView style={{ flex: 1 }}>
          <SafeAreaProvider>
            <BootstrapFailed
              retrying={state.status === 'booting'}
              onRetry={() => void controller.ensureRuntime().catch(() => {})}
            />
          </SafeAreaProvider>
        </GestureHandlerRootView>
      </RootTheme>
    );
  }

  return (
    <RootTheme choice={choice} loaded={appearanceLoaded}>
      <GestureHandlerRootView style={{ flex: 1 }}>
        <SafeAreaProvider>
          <QueryClientProvider client={runtime.queryClient}>
            <DataProvider db={runtime.db}>
              <DriveProvider host={runtime.drive}>
                <SessionProvider flushBeforeSignOut={flush} recording={recording}>
                  <AuthGate>
                    {/* A lockout covers every route, native modals included (U2, rev1: I12). */}
                    <LockoutGate>
                      {/* Portrait everywhere; only the HUD route turns (rev1: I17, U2's layout). */}
                      <Stack screenOptions={{ headerShown: false, orientation: 'portrait' }}>
                        <Stack.Screen name="index" />
                        <Stack.Screen name="(auth)" />
                        <Stack.Screen name="(onboarding)" />
                        <Stack.Screen name="update-required" />
                        <Stack.Screen name="(tabs)" />
                        <Stack.Screen name="(app)" />
                        <Stack.Screen name="legal/[doc]" />
                        {/* No swipe-back out of a drive: it is left through its own controls. A card
                            that slides up, never a native modal: a modal presented or dismissed while
                            RoadWise is in the background can leave the window blank. */}
                        <Stack.Screen
                          name="drive"
                          options={{ gestureEnabled: false, presentation: 'card', animation: 'slide_from_bottom' }}
                        />
                      </Stack>
                    </LockoutGate>
                  </AuthGate>
                  <RuntimeHosts runtime={runtime} ready={ready && runtime !== null} />
                  {/* DashPal: the found-nearby offer, a deferred box link, alerts off the HUD. */}
                  <DashpalPromptHost />
                  {/* The App Store's newer version: a system alert with Update, on opening RoadWise. */}
                  <AppUpdatePrompt />
                </SessionProvider>
              </DriveProvider>
            </DataProvider>
          </QueryClientProvider>
        </SafeAreaProvider>
      </GestureHandlerRootView>
    </RootTheme>
  );
}

// Inside EAS Observe's root in a release build (it times the first render); unchanged elsewhere.
export default withCrashReporting(RootLayout);
