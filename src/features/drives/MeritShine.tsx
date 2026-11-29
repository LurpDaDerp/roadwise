import type { MeritTier } from '@scoring';
import { LinearGradient } from 'expo-linear-gradient';
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withDelay, withSequence, withTiming, type SharedValue } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, RadialGradient, Stop } from 'react-native-svg';

import { useTheme } from '@/ui';

import {
  GLINT,
  glintFlareAt,
  GLINT_PROFILE,
  MERIT_REVEAL,
  RIDGE_BAND,
  RIDGE_LOCATIONS,
  RIDGE_PROFILE,
  SHINE_ANGLE_DEG,
  SHINE_LOCATIONS,
  shineColor,
  shineStops,
  shineTravel,
  type ShineGround,
} from './meritReveal';

/**
 * How the shine shows: `none` (no band or glint; a tier 4 or 5 share card keeps its ridge),
 * `parked` (resting where a pass ends), or `animated` (one pass when it turns on, then parked; a
 * tier 3 card simply parks).
 */
export type ShineMode = 'none' | 'parked' | 'animated';

export type MeritShineHandle = {
  /** Play `passes` passes after `delay` ms, then fade the parked band (and the glint) in. 0 passes: just the fade. */
  run: (passes: number, delay: number) => void;
  /** Hide the band and the glint at once (before a reveal reaches them). */
  hide: () => void;
  /** Stop any pass and rest parked at once. */
  rest: () => void;
};

const ANGLE = `${SHINE_ANGLE_DEG}deg`;

/** A strip turned to the band's lean, centred `x` (a share of the width) across at mid-height. */
function Strip({
  width,
  height,
  stripWidth,
  colors,
  locations,
  x,
  opacity,
  testID,
}: {
  width: number;
  height: number;
  stripWidth: number;
  colors: readonly string[];
  locations: readonly number[];
  x: SharedValue<number> | number;
  opacity?: SharedValue<number>;
  testID: string;
}) {
  const length = Math.hypot(width, height) * 1.2 + stripWidth;
  const style = useAnimatedStyle(() => ({
    opacity: opacity ? opacity.get() : 1,
    transform: [{ translateX: (typeof x === 'number' ? x : x.get()) * width }, { rotate: ANGLE }],
  }));
  return (
    <Animated.View
      pointerEvents="none"
      testID={testID}
      style={[{ position: 'absolute', left: -stripWidth / 2, top: (height - length) / 2, width: stripWidth, height: length }, style]}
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
 * A merit card's shine (tiers 3 to 5, `MERIT_REVEAL`): on the share card a lighter ridge of the
 * tier's hue (tiers 4 and 5), then the specular band, a wide soft diagonal with a narrow bright core
 * leaning from upper right to lower left, and on tier 5 a short glint (`GLINT`: the share card's
 * top-right corner, the hero's bottom-right).
 * White on a dark ground (warm white for gold), a light tint of the tier on paper. Fills its parent
 * (which clips it to its corners), under the text; decoration only, hidden from screen readers.
 * Passes run on the UI thread and always end parked; nothing loops. Under Reduce Motion it only
 * ever rests parked.
 */
export const MeritShine = forwardRef<
  MeritShineHandle,
  {
    tier: MeritTier;
    ground: ShineGround;
    width: number;
    height: number;
    /** Where the band parks: its centre at mid-height, a share of the width (`SHINE_PARK`). */
    park: number;
    mode?: ShineMode;
    /** Draw the ridge (the share card). */
    ridge?: boolean;
    /** Start hidden: a reveal will `run` it. */
    hidden?: boolean;
    testID?: string;
  }
>(function MeritShine({ tier, ground, width, height, park, mode = 'parked', ridge = false, hidden = false, testID = 'merit-shine' }, ref) {
  const t = useTheme();
  const still = t.reduceMotion;
  const R = t.motion.reward;
  const s = MERIT_REVEAL[tier].shine;
  const core = s.core[ground];
  const bandWidth = s.band * width;
  // The band's gradient carries the pass's core; parked, it rests at this share of it.
  const parkedOpacity = core.sweep > 0 ? core.parked / core.sweep : 0;
  const color = shineColor(tier, ground);
  const glintAt = ground === 'card' ? GLINT : GLINT.hero;
  const x = useSharedValue(park);
  const bandOpacity = useSharedValue(hidden ? 0 : parkedOpacity);
  const glintOpacity = useSharedValue(hidden ? 0 : GLINT.rest);
  const glintScale = useSharedValue(1);
  const running = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = useCallback(() => {
    cancelAnimation(x);
    cancelAnimation(bandOpacity);
    cancelAnimation(glintOpacity);
    cancelAnimation(glintScale);
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    running.current = false;
  }, [x, bandOpacity, glintOpacity, glintScale]);

  const rest = useCallback(() => {
    stop();
    x.set(park);
    bandOpacity.set(parkedOpacity);
    glintOpacity.set(GLINT.rest);
    glintScale.set(1);
  }, [stop, x, park, bandOpacity, parkedOpacity, glintOpacity, glintScale]);

  const run = useCallback(
    (passes: number, delay: number) => {
      if (s.mode === 'none') return;
      if (still) {
        rest();
        return;
      }
      stop();
      running.current = true;
      const n = s.mode === 'sweep' ? passes : 0;
      const { from, to } = shineTravel(width, height, bandWidth);
      const [f, e] = [from / width, to / width];
      const ease = Easing.inOut(Easing.cubic);
      const passMs = n * R.sweep + Math.max(0, n - 1) * R.sweepGap;
      if (n > 0) {
        const steps: number[] = [];
        for (let i = 0; i < n; i++) {
          steps.push(withDelay(i === 0 ? 0 : R.sweepGap, withTiming(f, { duration: 0 })), withTiming(e, { duration: R.sweep, easing: ease }));
        }
        x.set(withDelay(delay, withSequence(...steps, withTiming(park, { duration: 0 }))));
      } else {
        x.set(park);
      }
      // Fully drawn during the passes, then out and back in, parked.
      bandOpacity.set(
        withSequence(
          withTiming(n > 0 ? bandOpacity.get() : 0, { duration: 0 }),
          withDelay(delay, withTiming(n > 0 ? 1 : 0, { duration: n > 0 ? 120 : 0 })),
          withDelay(Math.max(0, passMs - 120), withTiming(0, { duration: 0 })),
          withTiming(parkedOpacity, { duration: R.settle })
        )
      );
      if (s.glint) {
        // The glint flares as each pass's core crosses it, then rests.
        const flareAt = glintFlareAt(width, height, bandWidth, glintAt);
        const flare: number[] = [];
        let at = 0;
        for (let i = 0; i < n; i++) {
          const hit = i * (R.sweep + R.sweepGap) + flareAt;
          flare.push(withDelay(Math.max(0, hit - at), withTiming(GLINT.peak, { duration: R.glint * 0.4 })), withTiming(GLINT.rest, { duration: R.glint * 0.6 }));
          at = hit + R.glint;
        }
        if (n === 0) flare.push(withTiming(GLINT.rest, { duration: R.settle }));
        glintOpacity.set(withSequence(withTiming(0, { duration: 0 }), withDelay(delay, withSequence(...flare))));
        if (n > 0) {
          const grow: number[] = [];
          at = 0;
          for (let i = 0; i < n; i++) {
            const hit = i * (R.sweep + R.sweepGap) + flareAt;
            grow.push(withDelay(Math.max(0, hit - at), withTiming(1.15, { duration: R.glint * 0.4 })), withTiming(1, { duration: R.glint * 0.6 }));
            at = hit + R.glint;
          }
          glintScale.set(withSequence(withTiming(0.4, { duration: 0 }), withDelay(delay, withSequence(...grow))));
        }
      }
      timer.current = setTimeout(() => {
        timer.current = null;
        running.current = false;
      }, delay + passMs + R.settle);
    },
    [s.mode, s.glint, still, rest, stop, width, height, bandWidth, glintAt, R, x, park, bandOpacity, parkedOpacity, glintOpacity, glintScale]
  );

  const hide = useCallback(() => {
    stop();
    bandOpacity.set(0);
    glintOpacity.set(0);
  }, [stop, bandOpacity, glintOpacity]);

  useImperativeHandle(ref, () => ({ run, hide, rest }), [run, hide, rest]);

  // A new tier (an event removed), ground or size while resting: rest in its own place and strength.
  useEffect(() => {
    if (!running.current && !hidden) rest();
  }, [tier, ground, width, height, hidden, rest]);
  // `animated`: one pass each time it turns on (a parked-only tier just rests; Reduce Motion too).
  useEffect(() => {
    if (mode === 'animated' && s.mode === 'sweep') run(1, 0);
  }, [mode, s.mode, run]);
  useEffect(() => stop, [stop]);

  const glintStyle = useAnimatedStyle(() => ({ opacity: glintOpacity.get(), transform: [{ rotate: ANGLE }, { scaleY: glintScale.get() }] }));
  const glintId = `glint${useId().replace(/[^a-zA-Z0-9]/g, '')}`;

  if (s.mode === 'none' || width <= 0 || height <= 0) return null;
  const showBand = mode !== 'none';
  const glintW = Math.max(GLINT.min, GLINT.width * width);
  const glintL = GLINT.length * height;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
      testID={testID}
    >
      {ridge && s.ridge ? (
        <Strip
          width={width}
          height={height}
          stripWidth={RIDGE_BAND * width}
          colors={shineStops(s.ridge.color, s.ridge.alpha, RIDGE_PROFILE)}
          locations={RIDGE_LOCATIONS}
          x={park}
          testID={`${testID}-ridge`}
        />
      ) : null}
      {showBand ? (
        <Strip width={width} height={height} stripWidth={bandWidth} colors={shineStops(color, core.sweep)} locations={SHINE_LOCATIONS} x={x} opacity={bandOpacity} testID={`${testID}-band`} />
      ) : null}
      {showBand && s.glint ? (
        <Animated.View
          testID={`${testID}-glint`}
          style={[
            { position: 'absolute', left: glintAt.x * width - glintW / 2, top: glintAt.y * height - glintL / 2, width: glintW, height: glintL },
            glintStyle,
          ]}
        >
          <Svg width={glintW} height={glintL}>
            <Defs>
              <RadialGradient id={glintId} cx="50%" cy="50%" rx="50%" ry="50%">
                {GLINT_PROFILE.map(([offset, a]) => (
                  <Stop key={offset} offset={offset} stopColor={color} stopOpacity={a} />
                ))}
              </RadialGradient>
            </Defs>
            <Ellipse cx={glintW / 2} cy={glintL / 2} rx={glintW / 2} ry={glintL / 2} fill={`url(#${glintId})`} />
          </Svg>
        </Animated.View>
      ) : null}
    </View>
  );
});
