import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { usePathname, useRouter } from 'expo-router';
import { type ReactNode, useEffect, useRef } from 'react';
import { BackHandler } from 'react-native';

import { useDrive } from '@/drive/useDrive';
import { useAppActive, useAppBehind } from '@/lib/appState';

import { DRIVE_HREF, DRIVE_SCREEN } from './hudCopy';

/** The keep-awake tag held while a drive records (or a Start drive swipe waits for the car). */
export const KEEP_AWAKE_TAG = 'roadwise-drive';

/**
 * The drive's hold on the app, wrapped around the root `Stack`. It renders its children unchanged
 * and:
 * - keeps the screen awake while a drive records, or a Start drive swipe waits for the car to move,
 *   whatever route shows;
 * - swallows Android back on the driving screen while a drive records, so a drive is left only
 *   through End or "Not driving?";
 * - holds the app on the driving screen while any drive records, automatic or Start drive: another
 *   route on top goes back to the driving screen while the car moves (`lockedOut`; a notification
 *   tap mid-drive), and each time RoadWise comes to the front, so opening RoadWise during a drive
 *   that started behind lands on the driving screen. Nothing but End, "Not driving?", the
 *   navigation button (under 35 mph; with its list of apps, part of the driving screen), the
 *   emergency button with its panel and the weather banner's ✕ takes a touch while moving.
 *
 * It never brings RoadWise to the foreground, and never navigates while RoadWise is in the
 * background (`inactive` is still in front): what happens there waits for the front.
 */
export function LockoutGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { recording, lockedOut, waiting } = useDrive((s) => ({
    recording: s.status === 'recording',
    lockedOut: s.status === 'recording' && s.lockedOut,
    waiting: s.waiting !== null,
  }));
  const onDriveScreen = pathname === DRIVE_SCREEN;
  const active = useAppActive();
  const behind = useAppBehind();

  // One rule, run only with RoadWise in front (a navigation in the background can leave the window
  // blank): during a drive, another route goes back to the driving screen while the car moves, and
  // whatever was showing goes there when RoadWise has just come to the front. A lockout that
  // happened behind waits for the front. Once per commit, whichever of the two holds.
  const wasActive = useRef(active);
  useEffect(() => {
    const justBecameActive = active && !wasActive.current;
    wasActive.current = active;
    if (behind || !recording || onDriveScreen) return;
    if (lockedOut || justBecameActive) router.dismissTo(DRIVE_HREF);
  }, [behind, active, recording, lockedOut, onDriveScreen, router]);

  const awake = recording || waiting;
  useEffect(() => {
    if (!awake) return;
    void activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => {
      void deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [awake]);

  const blockBack = recording && onDriveScreen;
  useEffect(() => {
    if (!blockBack) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => true);
    return () => sub.remove();
  }, [blockBack]);

  return <>{children}</>;
}
