// The map back to the car (both phones), opened from Home's "Where did I park?". Nothing but the
// map: the car where the last drive ended, you (moving with each GPS fix, your beam turning with
// the phone's compass), the distance to the car bottom right in the driver's units, ✕ top left and,
// once you reach the car, Done top right. The map keeps you and the car in view and zooms with the
// distance (a pan or pinch of yours holds it for 8 s). At the car (`arrived`): a success haptic,
// rings out from the car and Done. Done ends the card for that drive; ✕ leaves at any time, asking
// first when you're not at the car yet. No directions.
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, AppState, Platform, Pressable, StyleSheet, Text, useColorScheme, View } from 'react-native';
import type MapViewType from 'react-native-maps';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withDelay, withRepeat, withTiming, ZoomIn } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useDataSource } from '@/data/queries/context';
import { useUnits } from '@/data/queries/units';
import { headingDelta, headingOf, watchPhoneHeading, type HeadingReading } from '@/features/drive/useDeviceHeading';
import { useSettling } from '@/features/drives/Pin';
import { loadMaps } from '@/features/drives/RouteMap';
import { androidMapLook } from '@/features/settings/mapStyle';
import { haversineMeters, type LatLng } from '@/lib/geo';
import { useAnnounce } from '@/ui';
import { fontFamilies } from '@/ui/fonts';
import { haptics } from '@/ui/haptics';

import { parkedCopy } from './copy';
import { CarMark, YouMark } from './Markers';
import { arrived, markParkedDone, readParkedSpot, walkDistance, walkRefit, walkRegion, WALK_MIN_DELTA, type ParkedSpot, type WalkRegion } from './model';

const copy = parkedCopy.map;

/** A pan or pinch holds the map where you put it this long before it follows you again. */
export const WALK_HOLD_MS = 8_000;
/** The success green of the Done button and the rings (white text on it: 5.2:1). */
const DONE_GREEN = '#0A7A43';

interface Fix extends LatLng {
  /** Horizontal accuracy, metres, or null. */
  acc: number | null;
}

type FixState = Fix | null | 'denied';

const norm = (d: number): number => ((d % 360) + 360) % 360;

/**
 * Your position while the screen is up and RoadWise is in front: GPS at its best, every second.
 * Without location allowed, it says so ('denied').
 */
function useWalkFix(): FixState {
  const [fix, setFix] = useState<FixState>(null);
  const [active, setActive] = useState(AppState.currentState !== 'background');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => setActive(s !== 'background'));
    return () => sub.remove();
  }, []);
  useEffect(() => {
    if (!active) return;
    let live = true;
    let sub: { remove(): void } | null = null;
    void (async () => {
      // Only read: RoadWise asks for location in its own permission flow, never here.
      const perm = await Location.getForegroundPermissionsAsync();
      if (!live) return;
      if (perm.status !== Location.PermissionStatus.GRANTED) {
        setFix('denied');
        return;
      }
      const s = await Location.watchPositionAsync({ accuracy: Location.Accuracy.BestForNavigation, timeInterval: 1000, distanceInterval: 0 }, (l) => {
        if (!live) return;
        const acc = l.coords.accuracy;
        setFix({ lat: l.coords.latitude, lng: l.coords.longitude, acc: typeof acc === 'number' && Number.isFinite(acc) && acc >= 0 ? acc : null });
      });
      if (live) sub = s;
      else s.remove();
    })().catch(() => {
      if (live) setFix('denied');
    });
    return () => {
      live = false;
      sub?.remove();
    };
  }, [active]);
  return fix;
}

/**
 * Where the phone points (degrees from north), eased toward each new compass reading every frame so
 * the beam turns smoothly and with no lag to speak of; null with no compass or no reading yet.
 */
function useLiveHeading(): number | null {
  const [shown, setShown] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    let target: number | null = null;
    let cur: number | null = null;
    let frame: number | null = null;
    let sub: { remove(): void } | null = null;
    const step = () => {
      frame = null;
      if (!live || target === null) return;
      if (cur === null) cur = target;
      else {
        const d = headingDelta(cur, target);
        cur = Math.abs(d) < 0.4 ? target : norm(cur + d * 0.35);
      }
      setShown(Math.round(cur * 10) / 10);
      if (cur !== target) frame = requestAnimationFrame(step);
    };
    const onReading = (h: HeadingReading) => {
      const deg = headingOf(h);
      if (!live || deg === null) return;
      target = deg;
      if (frame === null) frame = requestAnimationFrame(step);
    };
    watchPhoneHeading(onReading, () => {
      // The compass stopped: the beam goes, the person faces up.
      if (live) setShown(null);
    }).then(
      (s) => {
        if (live) sub = s;
        else s.remove();
      },
      () => {}
    );
    return () => {
      live = false;
      if (frame !== null) cancelAnimationFrame(frame);
      sub?.remove();
    };
  }, []);
  return shown;
}

/** One ring out from the car: grows and fades, `delay` after the others, twice over. */
function Ring({ delay }: { delay: number }) {
  const p = useSharedValue(0);
  useEffect(() => {
    p.value = withDelay(delay, withRepeat(withTiming(1, { duration: 1400, easing: Easing.out(Easing.cubic) }), 2, false));
  }, [delay, p]);
  const style = useAnimatedStyle(() => ({ opacity: 0.6 * (1 - p.value), transform: [{ scale: 0.4 + 2.8 * p.value }] }));
  return <Animated.View style={[styles.ring, style]} />;
}

/** When each ring leaves the car (ms): three rings 300 ms apart, each going out twice (1400 ms a pass). */
export const RING_STARTS_MS = [0, 300, 600, 1400, 1700, 2000] as const;

/** The rings at the car's place on screen, with a feel as each one leaves the car: a success with the first, a tick with the rest. */
function Rings({ at }: { at: { x: number; y: number } }) {
  useEffect(() => {
    const timers = RING_STARTS_MS.map((ms, i) => setTimeout(() => (i === 0 ? haptics.success() : haptics.tick()), ms));
    return () => timers.forEach(clearTimeout);
  }, []);
  return (
    <View pointerEvents="none" style={[styles.rings, { left: at.x - 40, top: at.y - 40 }]} testID="parked-rings">
      <Ring delay={0} />
      <Ring delay={300} />
      <Ring delay={600} />
    </View>
  );
}

export function ParkedMapScreen() {
  const router = useRouter();
  const { db } = useDataSource();
  const units = useUnits();
  const insets = useSafeAreaInsets();
  const dark = useColorScheme() === 'dark';
  const look = androidMapLook(dark ? 'dark' : 'light');
  const maps = loadMaps();
  const mapRef = useRef<MapViewType>(null);

  // From Settings (?any=1): where the latest drive ended, whatever Home's card would say.
  const always = useLocalSearchParams<{ any?: string }>().any === '1';
  const [spot, setSpot] = useState<ParkedSpot | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    readParkedSpot(db, always).then(
      (s) => {
        if (live) setSpot(s);
      },
      () => {
        if (live) setSpot(null);
      }
    );
    return () => {
      live = false;
    };
  }, [db, always]);

  const leave = useCallback(() => {
    if (router.canGoBack()) router.back();
    else router.replace('/home');
  }, [router]);
  // No car to find (the card was closed, or a drive since ended at Home): nothing here.
  useEffect(() => {
    if (spot === null) leave();
  }, [spot, leave]);

  const fixState = useWalkFix();
  const fix = fixState === 'denied' ? null : fixState;
  const heading = useLiveHeading();
  const car: LatLng | null = useMemo(() => (spot ? { lat: spot.lat, lng: spot.lng } : null), [spot]);
  const meters = fix && car ? haversineMeters(fix, car) : null;

  // At the car: latched, so a GPS wobble never takes Done away again.
  const [here, setHere] = useState(false);
  const [ringsAt, setRingsAt] = useState<{ x: number; y: number } | null>(null);
  useAnnounce(here ? copy.arrived : null);
  if (!here && meters !== null && fix !== null && arrived(meters, fix.acc)) setHere(true);
  useEffect(() => {
    if (!here || car === null) return;
    const map = mapRef.current;
    // The feel comes with the rings; with no map to put them on, a single success.
    if (map === null) {
      haptics.success();
      return;
    }
    map.animateToRegion({ latitude: car.lat, longitude: car.lng, latitudeDelta: WALK_MIN_DELTA * 0.6, longitudeDelta: (WALK_MIN_DELTA * 0.6) / Math.max(0.05, Math.cos((car.lat * Math.PI) / 180)) }, 500);
    setTimeout(() => {
      map
        .pointForCoordinate({ latitude: car.lat, longitude: car.lng })
        .then((pt) => setRingsAt({ x: pt.x, y: pt.y }))
        .catch(() => haptics.success());
    }, 560);
    // Once, as you reach the car.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [here]);

  // The map follows you and the car until you reach it, holding still a while after a pan or pinch.
  const shown = useRef<WalkRegion | null>(null);
  const holdUntil = useRef(0);
  const hold = useCallback(() => {
    holdUntil.current = Date.now() + WALK_HOLD_MS;
    shown.current = null;
  }, []);
  useEffect(() => {
    if (car === null || here || Date.now() < holdUntil.current) return;
    const next = walkRegion(fix, car);
    if (!walkRefit(shown.current, next)) return;
    shown.current = next;
    mapRef.current?.animateToRegion(next, 600);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by value: a new fix object at the same spot is no change
  }, [fix?.lat, fix?.lng, car?.lat, car?.lng, here]);

  const exit = () => {
    if (here) {
      leave();
      return;
    }
    Alert.alert(copy.leaveTitle, copy.leaveBody, [
      { text: copy.stay, style: 'cancel' },
      { text: copy.leave, style: 'destructive', onPress: leave },
    ]);
  };
  const done = () => {
    haptics.press();
    if (spot) void markParkedDone(db, spot.driveId).catch(() => {});
    leave();
  };

  const dist = meters === null ? null : walkDistance(meters, units);
  const ink = dark ? '#FFFFFF' : '#000000';
  const halo = dark ? 'rgba(0,0,0,0.55)' : 'rgba(255,255,255,0.85)';
  const chip = dark ? 'rgba(28,28,30,0.88)' : 'rgba(255,255,255,0.94)';
  const carSettling = useSettling(`car-${spot?.driveId ?? ''}`);
  const youSettling = useSettling(`you-${heading === null ? 'plain' : 'beam'}`);
  const initial = useMemo(() => (car ? walkRegion(null, car) : null), [car?.lat, car?.lng]); // eslint-disable-line react-hooks/exhaustive-deps

  let map: ReactNode = null;
  if (car !== null && initial !== null && maps !== null) {
    const MapView = maps.default;
    const { Marker } = maps;
    map = (
      <MapView
        key={look?.key}
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={initial}
        {...(look ? { userInterfaceStyle: look.userInterfaceStyle, customMapStyle: look.customMapStyle } : null)}
        showsUserLocation={false}
        showsMyLocationButton={false}
        showsCompass={false}
        showsScale={false}
        showsPointsOfInterests={false}
        showsTraffic={false}
        toolbarEnabled={false}
        rotateEnabled={false}
        pitchEnabled={false}
        moveOnMarkerPress={false}
        onPanDrag={hold}
        onRegionChangeComplete={(_r, d) => {
          if (d?.isGesture) hold();
        }}
        testID="parked-map"
      >
        <Marker coordinate={{ latitude: car.lat, longitude: car.lng }} anchor={{ x: 0.5, y: 0.5 }} tracksViewChanges={carSettling} zIndex={1} accessibilityLabel={copy.car}>
          <CarMark />
        </Marker>
        {fix !== null ? (
          <Marker
            coordinate={{ latitude: fix.lat, longitude: fix.lng }}
            anchor={{ x: 0.5, y: 0.5 }}
            // Google's map turns its marker natively (cheap, every frame); Apple's view turns itself.
            flat
            rotation={heading ?? 0}
            tracksViewChanges={youSettling}
            zIndex={2}
            accessibilityLabel={copy.you}
          >
            <View style={Platform.OS === 'android' ? null : { transform: [{ rotate: `${heading ?? 0}deg` }] }}>
              <YouMark beam={heading !== null} />
            </View>
          </Marker>
        ) : null}
      </MapView>
    );
  }

  return (
    <View style={[styles.fill, { backgroundColor: dark ? '#242424' : '#F2EFE9' }]} testID="parked-screen">
      {map}
      {maps === null && spot ? (
        <View style={styles.center}>
          <Text style={[styles.note, { color: ink }]}>{copy.noMap}</Text>
        </View>
      ) : null}
      {ringsAt ? <Rings at={ringsAt} /> : null}

      <Pressable
        onPress={exit}
        accessibilityRole="button"
        accessibilityLabel={copy.close}
        hitSlop={8}
        style={({ pressed }) => [styles.round, { top: insets.top + 8, left: 16, backgroundColor: chip, opacity: pressed ? 0.7 : 1 }]}
        testID="parked-close"
      >
        <Ionicons name="close" size={24} color={ink} accessible={false} />
      </Pressable>

      {here ? (
        <Animated.View entering={ZoomIn.springify().damping(14)} style={[styles.doneWrap, { top: insets.top + 8, right: 16 }]}>
          <Pressable
            onPress={done}
            accessibilityRole="button"
            accessibilityLabel={copy.done}
            style={({ pressed }) => [styles.done, { opacity: pressed ? 0.8 : 1 }]}
            testID="parked-done"
          >
            <Text style={styles.doneText}>{copy.done}</Text>
          </Pressable>
        </Animated.View>
      ) : null}

      {dist ? (
        <View
          accessible
          accessibilityLabel={copy.spoken(dist.value, dist.unitWord)}
          style={[styles.distance, { right: 20, bottom: insets.bottom + 20 }]}
          testID="parked-distance"
        >
          <Text style={[styles.value, { color: ink, textShadowColor: halo }]} maxFontSizeMultiplier={1.2}>
            {dist.value}
          </Text>
          <Text style={[styles.unit, { color: ink, textShadowColor: halo }]} maxFontSizeMultiplier={1.3}>
            {dist.unit}
          </Text>
        </View>
      ) : fixState === 'denied' ? (
        <View style={[styles.distance, { right: 20, left: 80, bottom: insets.bottom + 20 }]}>
          <Text style={[styles.note, { color: ink, textAlign: 'right', textShadowColor: halo, textShadowRadius: 6 }]}>{copy.noLocation}</Text>
        </View>
      ) : null}
    </View>
  );
}

const shadow = { shadowColor: '#000000', shadowOpacity: 0.18, shadowRadius: 8, shadowOffset: { width: 0, height: 2 }, elevation: 4 } as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  center: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center', padding: 32 },
  note: { fontSize: 15, lineHeight: 20, textAlign: 'center' },
  round: { position: 'absolute', width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', ...shadow },
  doneWrap: { position: 'absolute' },
  done: { height: 44, paddingHorizontal: 22, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: DONE_GREEN, ...shadow },
  doneText: { color: '#FFFFFF', fontSize: 17, fontWeight: '600' },
  distance: { position: 'absolute', alignItems: 'flex-end' },
  // The hero italic (Barlow Semi Condensed ExtraBold Italic), as on the store screenshots; a little room on the right so the slant isn't clipped.
  value: { fontFamily: fontFamilies.displayItalic, fontSize: 60, lineHeight: 64, letterSpacing: -1, fontVariant: ['tabular-nums'], paddingRight: 4, textShadowRadius: 8, textShadowOffset: { width: 0, height: 0 } },
  unit: { fontFamily: fontFamilies.label, fontSize: 18, lineHeight: 22, letterSpacing: 0.5, marginTop: -4, paddingRight: 4, textShadowRadius: 6, textShadowOffset: { width: 0, height: 0 } },
  rings: { position: 'absolute', width: 80, height: 80 },
  ring: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 40, borderWidth: 3, borderColor: DONE_GREEN, backgroundColor: 'rgba(10,122,67,0.12)' },
});

