import type { MeritTier } from '@scoring';
import { LinearGradient } from 'expo-linear-gradient';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withRepeat, withTiming, type SharedValue } from 'react-native-reanimated';

import { useTheme } from '@/ui';

import {
  fadeSlices,
  layerPath,
  MERIT_REVEAL,
  parkPhase,
  RIDGE_BAND,
  RIDGE_LOCATIONS,
  RIDGE_PARK,
  RIDGE_PROFILE,
  SHINE_LAYER_NAMES,
  SHINE_LAYERS,
  SHINE_PARK,
  shineColor,
  shineStops,
  type ShineGround,
  type ShineLayerName,
} from './meritReveal';

/**
 * How the shine shows: `none` (no light; a tier 4 or 5 share card keeps its ridge), `still`
 * (resting where it parks), or `loop` (gliding across the card without end on tiers 4 and 5; a
 * tier 3 card simply rests).
 */
export type ShineMode = 'none' | 'still' | 'loop';

export type MeritShineHandle = {
  /** Fade the light in over `ms` (0: at once). */
  show: (ms: number) => void;
  /** Hide the light at once (before a reveal reaches it). */
  hide: () => void;
};

/** A strip turned to its lean, centred `centreX` pt across at mid-height. */
function Strip({
  height,
  stripWidth,
  angle,
  colors,
  locations,
  centreX,
  cycles,
  opacity,
  dim = 1,
  shiftY = 0,
  testID,
}: {
  height: number;
  stripWidth: number;
  angle: number;
  colors: readonly string[];
  locations: readonly number[];
  centreX: (cycles: number) => number;
  cycles: SharedValue<number>;
  opacity: SharedValue<number>;
  /** A fixed share of `opacity`. */
  dim?: number;
  /** Drawn inside a slice that starts this far down the card. */
  shiftY?: number;
  testID: string;
}) {
  const long = height * 3 + stripWidth;
  const style = useAnimatedStyle(() => ({ opacity: opacity.get() * dim, transform: [{ translateX: centreX(cycles.get()) }, { rotate: `${angle}deg` }] }));
  return (
    <Animated.View
      pointerEvents="none"
      testID={testID}
      style={[{ position: 'absolute', left: -stripWidth / 2, top: (height - long) / 2 - shiftY, width: stripWidth, height: long }, style]}
    >
      <LinearGradient
        colors={colors as unknown as readonly [string, string, ...string[]]}
        locations={locations as unknown as readonly [number, number, ...number[]]}
        start={{ x: 0, y: 0.5 }}
        end={{ x: 1, y: 0.5 }}
        style={StyleSheet.absoluteFill}
      />
    </Animated.View>
  );
}

/**
 * A merit card's shine (tiers 3 to 5, `MERIT_REVEAL`), like light across a foil card: on the share
 * card a lighter ridge of the tier's hue (tiers 4 and 5), then one wide soft band of light over it
 * (`SHINE_LAYERS`), fading into the card at both edges and leaning from upper right to lower left. White on a dark
 * ground (warm white for gold), a light tint of the tier on paper. Fills its parent (which clips it
 * to its corners), under the text; decoration only, hidden from screen readers.
 * On tiers 4 and 5 in `loop` it glides left to right without end on the UI thread, every cycle
 * joining the next without a seam; it rests where it parks, dimmer (`shine.rest`), while `running`
 * is false (the screen or the app behind), in `still`, and always under Reduce Motion.
 */
export const MeritShine = forwardRef<
  MeritShineHandle,
  {
    tier: MeritTier;
    ground: ShineGround;
    width: number;
    height: number;
    /** Where the layers park (and a loop starts): `SHINE_PARK`'s card or hero places. */
    park: 'card' | 'hero';
    mode?: ShineMode;
    /** False: hold still where it parks (the screen or the app is behind). */
    running?: boolean;
    /** Draw the ridge (the share card). */
    ridge?: boolean;
    /** Start hidden: a reveal will `show` it. */
    hidden?: boolean;
    /**
     * How strongly the shine shows `y` pt down (0..1): the share card's map fade, so over the map
     * the shine fades out just as the card's background does. Absent: in full everywhere.
     */
    fade?: (y: number) => number;
    testID?: string;
  }
>(function MeritShine({ tier, ground, width, height, park, mode = 'still', running = true, ridge = false, hidden = false, fade, testID = 'merit-shine' }, ref) {
  const t = useTheme();
  const s = MERIT_REVEAL[tier].shine;
  const moving = mode === 'loop' && s.mode === 'loop' && !t.reduceMotion && running && width > 0 && height > 0;
  const color = shineColor(tier, ground);
  const cycles = useSharedValue(0);
  const opacity = useSharedValue(hidden ? 0 : 1);
  const ridgeOpacity = useSharedValue(1);

  const show = useCallback(
    (ms: number) => {
      cancelAnimation(opacity);
      opacity.set(ms > 0 && !t.reduceMotion ? withTiming(1, { duration: ms }) : 1);
    },
    [opacity, t.reduceMotion]
  );
  const hide = useCallback(() => {
    cancelAnimation(opacity);
    opacity.set(0);
  }, [opacity]);
  useImperativeHandle(ref, () => ({ show, hide }), [show, hide]);

  // No longer hidden (a reveal skipped, or a later render): in full at once.
  useEffect(() => {
    if (!hidden) show(0);
  }, [hidden, show]);

  // The loop: whole cycles, linear, forever; held at the parked start whenever it isn't moving.
  useEffect(() => {
    cancelAnimation(cycles);
    cycles.set(0);
    if (!moving) return;
    cycles.set(withRepeat(withTiming(1, { duration: s.periodMs, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(cycles);
  }, [moving, s.periodMs, cycles]);

  // Each layer's copies: where each sits for a cycle count (a worklet), its gradient and its lean.
  const strips = useMemo(() => {
    if (width <= 0 || height <= 0) return [];
    const out: { key: string; name: ShineLayerName; stripWidth: number; centreX: (c: number) => number; colors: string[] }[] = [];
    for (const name of SHINE_LAYER_NAMES) {
      const core = s.core[ground][name];
      if (core <= 0) continue;
      const l = SHINE_LAYERS[name];
      const { from, gap, copies } = layerPath(name, width, height);
      const p0 = parkPhase(name, width, height, SHINE_PARK[park][name]);
      const colors = shineStops(color, core, l.profile);
      for (let k = 0; k < copies; k++) {
        const centreX = (c: number) => {
          'worklet';
          const f = p0 + c;
          return from + (f - Math.floor(f) + k) * gap;
        };
        out.push({ key: `${name}${k}`, name, stripWidth: l.width * width, centreX, colors });
      }
    }
    return out;
  }, [width, height, s.core, ground, park, color]);

  const slices = useMemo(() => (fade && height > 0 ? fadeSlices(height, fade) : null), [fade, height]);

  if (s.mode === 'none' || width <= 0 || height <= 0) return null;
  const lean = SHINE_LAYERS.band.angle;
  const ridgeX = RIDGE_PARK * width;
  /** The ridge and the light, drawn `shiftY` pt up (inside a slice that starts there). */
  const light = (shiftY: number) => (
    <>
      {ridge && s.ridge ? (
        <Strip
          shiftY={shiftY}
          height={height}
          stripWidth={RIDGE_BAND * width}
          angle={lean}
          colors={shineStops(s.ridge.color, s.ridge.alpha, RIDGE_PROFILE)}
          locations={RIDGE_LOCATIONS}
          centreX={() => {
            'worklet';
            return ridgeX;
          }}
          cycles={cycles}
          opacity={ridgeOpacity}
          testID={`${testID}-ridge`}
        />
      ) : null}
      {mode !== 'none'
        ? strips.map((st) => (
            <Strip
              key={st.key}
              shiftY={shiftY}
              height={height}
              stripWidth={st.stripWidth}
              angle={SHINE_LAYERS[st.name].angle}
              colors={st.colors}
              locations={SHINE_LAYERS[st.name].locations}
              centreX={st.centreX}
              cycles={cycles}
              opacity={opacity}
              dim={moving ? 1 : s.rest}
              testID={`${testID}-${st.name}`}
            />
          ))
        : null}
    </>
  );
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
      testID={testID}
    >
      {slices
        ? slices.map((sl) => (
            <View key={sl.top} style={{ position: 'absolute', left: 0, right: 0, top: sl.top, height: sl.height, overflow: 'hidden', opacity: sl.opacity }} testID={`${testID}-slice`}>
              {light(sl.top)}
            </View>
          ))
        : light(0)}
    </View>
  );
});
