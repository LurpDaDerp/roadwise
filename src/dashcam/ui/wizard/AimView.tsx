import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { memo, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withSequence, withTiming } from 'react-native-reanimated';

import { Text, useTheme } from '@/ui';
import { haptics } from '@/ui/haptics';

import { AIM_STALE_MS, aimLevel, aimLine, createAimAnnouncer, createGoodLatch } from '../../aim';
import { AIM_TURN_MS, aimTurnStartDeg } from '../../aimTurn';
import { dashpalCopy } from '../../copy';
import { jpegSize } from '../../jpeg';
import type { AimFrame } from '../../protocol';
import type { AimStatus, SetupFlow } from '../../setup';
import { jpegDataUri, type ViewOrient } from '../../view';
import { AimOverlay } from './AimOverlay';
import { aimPerf } from './aimPerf';
import { announce } from './StepTitle';

const copy = dashpalCopy.wizard.aim;

/** How often the screen looks whether its AIM reading went stale. */
export const AIM_STALE_CHECK_MS = 250;
/**
 * The picture's box is at most this share of the window's height: the square picture on a small
 * phone (iPhone SE: 267 pt of 667) leaves room in the sheet for the title, the hint and the buttons.
 */
export const AIM_MAX_HEIGHT_SHARE = 0.4;

/**
 * The two picture layers: an image loads in the back one, which becomes the front once loaded. While
 * the back one is still loading, the newest image waits in `next` (replacing an older one waiting
 * there) and loads once the back one is shown, so a phone that decodes slower than images arrive
 * still shows a new picture each time one has loaded.
 */
interface Layers {
  a: string | null;
  b: string | null;
  front: 'a' | 'b';
  loading: boolean;
  next: string | null;
}
const EMPTY: Layers = { a: null, b: null, front: 'a', loading: false, next: null };
const backOf = (l: Layers): 'a' | 'b' => (l.front === 'a' ? 'b' : 'a');

/**
 * A new image: into the back layer, or to wait while the back layer is still loading. The same
 * picture as the front one changes nothing, and the one the back layer already holds is shown at
 * once (an unchanged source would never report a load).
 */
function layersWithImage(l: Layers, uri: string): Layers {
  if (l.loading) return { ...l, next: uri };
  if (uri === l[l.front]) return l;
  const back = backOf(l);
  if (l[back] === uri) return { ...l, front: back };
  return { ...l, [back]: uri, loading: true };
}

/** The back layer finished (loaded, or failed: then it is not shown); the waiting image loads next. */
/** The layers with `uri` (an image that waited outside the state) as the one waiting to load next. */
const withWaiting = (l: Layers, uri: string | null): Layers => (uri !== null && l.loading ? { ...l, next: uri } : l);

function layersSettled(l: Layers, key: 'a' | 'b', uri: string, loaded: boolean): Layers {
  if (key !== backOf(l) || l[key] !== uri || !l.loading) return l;
  const shown: Layers = loaded ? { ...l, front: key, loading: false } : { ...l, loading: false };
  if (shown.next === null) return shown;
  return layersWithImage({ ...shown, next: null }, shown.next);
}

/** The picture's shape before the first image says otherwise: DashPal's square picture. */
export const AIM_DEFAULT_SIZE = { width: 128, height: 128 } as const;

/** RoadWise is not in the front (the app switcher, a call, the home screen). */
const away = (s: string | null | undefined): boolean => s === 'inactive' || s === 'background';

type Size = { width: number; height: number };

/**
 * The picture's two layers, on their own: a new image renders this component only (not the frame,
 * the hint or the screen), and an image that arrives while the back layer still decodes
 * waits in `next`, replacing an older one waiting there (a stale picture is dropped, never queued).
 * The first image of a new shape (from its JPEG header: square, or older firmware's 192 x 144 and
 * 144 x 192) is reported once. When DashPal turns the picture (a known orientation other than the
 * one shown), the first picture at the new one is shown turned to look exactly like the last, then
 * turns upright over `AIM_TURN_MS`, eased in and out (at once under Reduce Motion); the layers turn
 * together, so pictures that arrive meanwhile keep updating. An unknown orientation never turns.
 */
const AimPicture = memo(function AimPicture({
  flow,
  status,
  covered,
  onSize,
}: {
  flow: Pick<SetupFlow, 'onViewFrame'>;
  status: AimStatus;
  covered: boolean;
  onSize(size: Size): void;
}) {
  const th = useTheme();
  const [layers, setLayers] = useState<Layers>(EMPTY);
  /**
   * An image that arrived while the back layer still decodes waits here, not in the state: it would
   * only take `next`'s place, which nothing draws, so it costs no render. The load that ends the
   * decode takes it (and an image still waiting once nothing loads is shown then).
   */
  const waiting = useRef<string | null>(null);
  /** the back layer is decoding, as last rendered */
  const decoding = useRef(false);
  useLayoutEffect(() => {
    decoding.current = layers.loading;
    if (layers.loading || waiting.current === null) return;
    const uri = waiting.current;
    waiting.current = null;
    setLayers((l) => layersWithImage(l, uri));
  }, [layers.loading]);
  const shape = useRef<Size | null>(null);
  /** each image's number for `aimPerf` and its orientation (the newest few; this component's memory only) */
  const seen = useRef(new Map<string, { id: number; orient: ViewOrient }>());
  /** the orientation of the picture shown */
  const shownOrient = useRef<ViewOrient>(null);
  /** the layers' turn, screen degrees (clockwise positive) */
  const turn = useSharedValue(0);
  const turned = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.value}deg` }] }));

  useEffect(
    () =>
      flow.onViewFrame((jpeg, orient) => {
        const size = jpegSize(jpeg);
        if (size && (shape.current?.width !== size.width || shape.current?.height !== size.height)) {
          shape.current = size;
          onSize(size);
        }
        const uri = jpegDataUri(jpeg);
        const m = seen.current;
        m.set(uri, { id: aimPerf.arrived(), orient: orient ?? null });
        if (m.size > 4) m.delete(m.keys().next().value as string);
        if (decoding.current) waiting.current = uri;
        else setLayers((l) => layersWithImage(l, uri));
      }),
    [flow, onSize]
  );

  /** A picture is about to be shown: turn the layers when its orientation differs from the one shown. */
  const showing = (orient: ViewOrient): void => {
    const was = shownOrient.current;
    shownOrient.current = orient;
    if (orient === null || was === null || orient === was) return;
    const from = turn.value + aimTurnStartDeg(was, orient);
    cancelAnimation(turn);
    turn.value = th.reduceMotion ? 0 : withSequence(withTiming(from, { duration: 0 }), withTiming(0, { duration: AIM_TURN_MS, easing: Easing.inOut(Easing.cubic) }));
  };

  /** The image waiting for the decode to end, taken. */
  const takeWaiting = (): string | null => {
    const uri = waiting.current;
    waiting.current = null;
    return uri;
  };

  /** No picture left: the next one is shown upright, as it comes. */
  const forget = (): void => {
    waiting.current = null;
    shownOrient.current = null;
    cancelAnimation(turn);
    turn.value = 0;
  };

  // RoadWise leaving the front drops the images in the same render as the cover.
  const [seenCovered, setSeenCovered] = useState(covered);
  if (seenCovered !== covered) {
    setSeenCovered(covered);
    if (covered) setLayers(EMPTY);
  }
  // A refused picture, or one starting again, leaves no image behind.
  const [seenStatus, setSeenStatus] = useState(status);
  if (seenStatus !== status) {
    setSeenStatus(status);
    if (status === 'refused' || status === 'starting') setLayers(EMPTY);
  }
  const blank = covered || status === 'refused' || status === 'starting';
  useEffect(() => {
    if (blank) forget();
    // `forget` touches refs and the shared value only
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blank]);

  if (covered) return null;
  const layer = (key: 'a' | 'b') => {
    const uri = layers[key];
    if (uri === null) return null;
    const isFront = key === layers.front;
    return (
      <Image
        key={key}
        source={{ uri }}
        cachePolicy="none"
        transition={0}
        contentFit="cover"
        onLoad={() => {
          const info = seen.current.get(uri);
          if (info !== undefined) aimPerf.shown(info.id);
          // the back layer's picture loaded (the layers as last rendered): it becomes the front one now
          if (key === backOf(layers) && layers[key] === uri && layers.loading) showing(info?.orient ?? null);
          const next = takeWaiting();
          setLayers((x) => layersSettled(withWaiting(x, next), key, uri, true));
        }}
        onError={() => {
          const next = takeWaiting();
          setLayers((x) => layersSettled(withWaiting(x, next), key, uri, false));
        }}
        style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, opacity: isFront ? (status === 'stalled' ? 0.5 : 1) : 0, transform: [{ scaleX: -1 }] }}
        accessibilityElementsHidden
        importantForAccessibility="no"
        testID={`aim-layer-${key}`}
      />
    );
  };
  return (
    <Animated.View style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }, turned]} pointerEvents="none" testID="aim-turn">
      {layer('a')}
      {layer('b')}
    </Animated.View>
  );
});

/**
 * Screen 3's picture: what DashPal's camera sees, small, grey and live (up to about 30 pictures a
 * second), shown whole as a mirror in a box of its own shape (square; older firmware's 192 x 144 or
 * 144 x 192), upright for the face (DashPal turns it by quarter-turns, and the screen animates each
 * turn), with nothing drawn on it. A frame around the picture is coloured by DashPal's aim score
 * (`AimOverlay`) and never turns. "Good position" with a check (and a success haptic) once the aim
 * has held good for a second, a wider frame then, and the hint line under it says what to change; a screen reader hears
 * the line once it has held. Images come from `flow.onViewFrame` and stay in memory only (the
 * newest one, loaded with no cache); RoadWise leaving the front covers the picture and drops it in
 * the same render, before the system takes its snapshot.
 */
export function AimView({
  flow,
  status,
  goodHint,
}: {
  flow: Pick<SetupFlow, 'onViewFrame' | 'onAim'>;
  status: AimStatus;
  /** the line for a good aim (hint 0) where the button is not Next (the re-aim sheet's Done) */
  goodHint?: string;
}) {
  const th = useTheme();
  const win = useWindowDimensions();
  const [aim, setAim] = useState<AimFrame | null>(null);
  const [good, setGood] = useState(false);
  const [covered, setCovered] = useState(away(AppState.currentState));
  const [size, setSize] = useState<Size>(AIM_DEFAULT_SIZE);
  const [roomW, setRoomW] = useState<number | null>(null);
  const lastAimAt = useRef(0);
  const latch = useRef(createGoodLatch());
  const announcer = useRef(createAimAnnouncer());
  const onSize = useCallback((s: Size) => setSize(s), []);

  // The AIM frames: the frame's colour, the latch (with its haptic), the line and what a screen reader hears.
  useEffect(
    () =>
      flow.onAim((a) => {
        const at = Date.now();
        lastAimAt.current = a ? at : 0;
        const was = latch.current.good();
        const now = latch.current.push(a ? a.score : null, at);
        setAim(a);
        setGood(now);
        if (now && !was) haptics.success();
        if (a) {
          const said = announcer.current.next(goodHint !== undefined && a.hint === 0 ? goodHint : aimLine(a), now && !was, at);
          if (said) announce(said);
        }
      }),
    [flow, goodHint]
  );

  // No AIM for a second: no reading (a neutral frame, "Waiting for the picture…", no verdict).
  useEffect(() => {
    if (!aim) return;
    const timer = setInterval(() => {
      if (Date.now() - lastAimAt.current < AIM_STALE_MS) return;
      latch.current.push(null, Date.now());
      setAim(null);
      setGood(false);
    }, AIM_STALE_CHECK_MS);
    return () => clearInterval(timer);
  }, [aim]);

  // RoadWise leaving the front: covered and the images dropped in one render.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      const gone = away(s);
      setCovered(gone);
      if (gone) {
        setAim(null);
        setGood(false);
      }
    });
    return () => sub.remove();
  }, []);

  const live = status === 'live' || status === 'stalled';
  const fresh = live ? aim : null;
  const line =
    status === 'starting' ? copy.starting : status === 'stalled' ? copy.stalled : goodHint !== undefined && fresh?.hint === 0 ? goodHint : aimLine(fresh);
  // The box keeps the picture's shape, as wide as the room allows and at most AIM_MAX_HEIGHT_SHARE of the window high.
  const aspect = size.width / size.height;
  const boxW = roomW === null ? null : Math.min(roomW, win.height * AIM_MAX_HEIGHT_SHARE * aspect);
  const onRoom = (e: LayoutChangeEvent) => setRoomW(Math.round(e.nativeEvent.layout.width));

  return (
    <View style={{ gap: th.space.md }}>
      <View onLayout={onRoom} style={{ width: '100%', alignItems: 'center' }} testID="aim-room">
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={copy.videoLabel}
          accessibilityValue={{ text: line }}
          style={{
            width: boxW ?? '100%',
            aspectRatio: aspect,
            backgroundColor: '#000000',
            borderRadius: th.radius.lg,
            borderCurve: 'continuous',
            overflow: 'hidden',
          }}
          testID="aim-video"
        >
          <AimPicture flow={flow} status={status} covered={covered} onSize={onSize} />
          {covered || boxW === null ? null : <AimOverlay level={fresh ? aimLevel(fresh.score) : null} good={good && fresh !== null} radius={th.radius.lg} />}
          {status === 'starting' && !covered ? (
            <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'center' }}>
              <ActivityIndicator color="#FFFFFF" testID="aim-spinner" />
            </View>
          ) : null}
          {good && fresh !== null && !covered ? (
            <View
              style={{
                position: 'absolute',
                top: th.space.sm,
                right: th.space.sm,
                flexDirection: 'row',
                alignItems: 'center',
                gap: th.space.xs,
                paddingHorizontal: th.space.sm,
                paddingVertical: th.space.xs,
                borderRadius: th.radius.pill,
                backgroundColor: 'rgba(0, 0, 0, 0.6)',
              }}
              testID="aim-good"
            >
              <Ionicons name="checkmark-circle" size={18} color="#FFFFFF" />
              <Text variant="footnote" style={{ color: '#FFFFFF' }}>
                {copy.good}
              </Text>
            </View>
          ) : null}
          {covered ? <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: '#000000' }} testID="aim-cover" /> : null}
        </View>
      </View>
      {status === 'refused' ? null : (
        // Said through the announcer (once held, rate-limited), not a live region that would say every change.
        <Text variant="callout" testID="aim-hint" style={{ minHeight: 44 }}>
          {line}
        </Text>
      )}
    </View>
  );
}
