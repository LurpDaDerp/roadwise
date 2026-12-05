// RoadWise's place on the phone (AppState), as screens and hosts read it.
//
// JS keeps running while RoadWise is in the background (background location records the drive),
// so the drive's state changes there too. Navigation the app starts on its own (not from a touch)
// never runs in the background: it waits and runs the moment RoadWise is in front again. A UIKit
// presentation or dismissal started in the background can be left half done, and the window then
// shows only its background colour. `inactive` counts as in front: Control Center, a call banner,
// Siri or the unlock transition over the screen leaves RoadWise showing.
import { useEffect, useState } from 'react';
import { AppState, type AppStateStatus } from 'react-native';

/** In front; a state not (yet) known counts as in front, as the drive store reads it. */
const isActive = (s: AppStateStatus | null | undefined): boolean => typeof s !== 'string' || s === 'active' || s === 'unknown';

/** In the background (`inactive` is still in front). */
export const isBehind = (s: AppStateStatus | null | undefined): boolean => s === 'background';

/** RoadWise is in the background this instant (`AppState.currentState`). */
export const appBehindNow = (): boolean => isBehind(AppState.currentState);

/** RoadWise is in front (AppState `active`), live. */
export function useAppActive(): boolean {
  const [active, setActive] = useState(() => isActive(AppState.currentState));
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setActive(isActive(next)));
    return () => sub.remove();
  }, []);
  return active;
}

/**
 * RoadWise is in the background (AppState `background`), live. `inactive` is not: Control Center,
 * a call banner or Siri over the screen leaves it showing, and its speed, sign and compass keep
 * updating.
 */
export function useAppBehind(): boolean {
  const [behind, setBehind] = useState(appBehindNow);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setBehind(isBehind(next)));
    return () => sub.remove();
  }, []);
  return behind;
}
