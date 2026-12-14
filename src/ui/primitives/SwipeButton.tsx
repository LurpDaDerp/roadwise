import { Ionicons } from '@expo/vector-icons';
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { ActivityIndicator, StyleSheet, View, type LayoutChangeEvent } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Easing,
  cancelAnimation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSpring,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { scheduleOnRN } from 'react-native-worklets';

import { withActivate } from '../a11y/actions';
import { haptics } from '../haptics';
import { useOsReduceMotion } from '../theme';
import type { IconName } from './Button';

export type SwipeButtonColors = {
  /** The capsule at rest. */
  track: string;
  /** What the knob reveals behind it as it slides (an accent). */
  fill: string;
  /** The disc and the icon on it. */
  knob: string;
  knobInk: string;
  /** The trailing chevrons. */
  hint: string;
};

export type SwipeButtonProps = {
  /** The printed words, to the right of the knob: drawn by the caller in its own type. */
  label: ReactNode;
  accessibilityLabel: string;
  accessibilityHint?: string;
  /** The icon on the knob (the caller swaps it for a state, such as a lock while disabled). */
  icon: IconName;
  colors: SwipeButtonColors;
  /** The capsule's height in pt; the knob is this less 12. Default 64. */
  height?: number;
  /** The action is under way: the knob sits at the end with a spinner and takes no swipe. */
  busy?: boolean;
  /** Greyed out (half strength), its chevrons gone: it takes no swipe and no screen-reader activate. */
  disabled?: boolean;
  onSwipe: () => void;
  testID?: string;
  /**
   * How far (pt) a finger may move up or down before the drag counts as horizontal and the swipe
   * gives way (only before it starts). Default 16: a swipe inside a scroll view leaves vertical drags
   * to it. Where nothing scrolls, wider forgives a diagonal start (End takes 24).
   */
  verticalSlop?: number;
  /**
   * The chevrons' wave, pointing the way to swipe (default on). Off, or with Reduce Motion, they
   * stand still, brightening toward the end they point at.
   */
  hintMotion?: boolean;
};

/** How far (of the knob's full travel) a drag must reach to arm the swipe… */
export const SWIPE_COMMIT = 0.6;
/** …and never less than this (pt), so a short track still takes a deliberate drag (capped at the travel). */
export const SWIPE_COMMIT_MIN_PT = 72;
/** Armed, the knob stays at the end until the finger comes back this far (pt) under the commit point. */
export const SWIPE_DISARM_PT = 24;
/** Let go of the end, the knob slides back to the finger over this long (ms) instead of jumping to it. */
export const SWIPE_CATCH_MS = 160;
/** A quick flick counts when let go at this speed (pt/s) or faster… */
export const SWIPE_FLING_PT_S = 800;
/** …past this much of the travel (and at least `SWIPE_FLING_MIN_PT`, capped at the travel). */
export const SWIPE_FLING_FROM = 0.4;
export const SWIPE_FLING_MIN_PT = 56;

/** Where a drag arms the swipe on a knob that travels `travel` pt: 60 % of it, at least 72 pt. */
export function swipeCommitAt(travel: number): number {
  'worklet';
  return Math.min(travel, Math.max(SWIPE_COMMIT * travel, SWIPE_COMMIT_MIN_PT));
}

/** How far a flick must have carried the knob to count: 40 % of the travel, at least 56 pt. */
export function swipeFlingFrom(travel: number): number {
  'worklet';
  return Math.min(travel, Math.max(SWIPE_FLING_FROM * travel, SWIPE_FLING_MIN_PT));
}
/** After a swipe, the knob slides home this long after its action is (or stops being) not busy. */
export const SWIPE_SETTLE_MS = 800;
const PAD = 6;

/** One pass of the chevrons' wave (ms): the three light in turn over the first ~45 %, then rest. */
export const CHEVRON_WAVE_MS = 2000;
/** Where (of a pass) each chevron is brightest, left to right. */
const CHEVRON_PEAKS = [0.12, 0.24, 0.36] as const;
/** How long (of a pass) each one takes to brighten, and as long to fade back. */
const CHEVRON_RISE = 0.12;
/** At rest in the wave, and the still chevrons' strengths, left to right. */
const CHEVRON_DIM = 0.3;
const CHEVRON_STILL = [0.4, 0.65, 1] as const;
/** How far (pt) a chevron leans the way it points at its brightest. */
const CHEVRON_NUDGE = 2;
/** Chevron glyph size and the overlap between neighbours (pt), so the three read as one `›››`. */
const CHEVRON_SIZE = 18;
const CHEVRON_STEP = 9;
/** The width the chevrons take at the right of the capsule. */
const CHEVRONS_W = CHEVRON_SIZE + 2 * CHEVRON_STEP;

function Chevron({ i, phase, moving, color }: { i: 0 | 1 | 2; phase: SharedValue<number>; moving: boolean; color: string }) {
  const style = useAnimatedStyle(() => {
    if (!moving) return { opacity: CHEVRON_STILL[i], transform: [{ translateX: 0 }] };
    // A smooth bump around this chevron's peak: 0 away from it, 1 at it.
    const d = Math.abs(phase.get() - CHEVRON_PEAKS[i]) / CHEVRON_RISE;
    const b = d >= 1 ? 0 : 0.5 + 0.5 * Math.cos(Math.PI * d);
    return { opacity: CHEVRON_DIM + (1 - CHEVRON_DIM) * b, transform: [{ translateX: CHEVRON_NUDGE * b }] };
  });
  return (
    <Animated.View style={[{ position: 'absolute', left: i * CHEVRON_STEP }, style]}>
      <Ionicons name="chevron-forward" size={CHEVRON_SIZE} color={color} />
    </Animated.View>
  );
}

/**
 * Three chevrons, `›››`, pointing the way to swipe. Moving, a wave of light runs through them left
 * to right (each brightens and leans 2 pt forward in turn, 240 ms apart), then they rest about a
 * second before the next: the sequential-arrow cue of a slide-to-act control. On the UI thread.
 */
function ChevronHint({ moving, color }: { moving: boolean; color: string }) {
  const phase = useSharedValue(1);
  useEffect(() => {
    if (!moving) {
      cancelAnimation(phase);
      phase.set(1);
      return;
    }
    phase.set(0);
    phase.set(withRepeat(withTiming(1, { duration: CHEVRON_WAVE_MS, easing: Easing.linear }), -1, false));
    return () => cancelAnimation(phase);
  }, [moving, phase]);
  return (
    <View style={{ width: CHEVRONS_W, height: CHEVRON_SIZE }}>
      <Chevron i={0} phase={phase} moving={moving} color={color} />
      <Chevron i={1} phase={phase} moving={moving} color={color} />
      <Chevron i={2} phase={phase} moving={moving} color={color} />
    </View>
  );
}
const SPRING = { damping: 18, stiffness: 220, mass: 0.6 } as const;

/**
 * What is left of the knob's slide back to the finger joins `x`, so whatever moves the knob next (the
 * magnet, letting go) starts from where it shows.
 */
function land(x: SharedValue<number>, lag: SharedValue<number>) {
  'worklet';
  const l = lag.get();
  if (l === 0) return;
  lag.set(0);
  x.set(x.get() + l);
}

/**
 * Swipe-to-confirm: a capsule with a knob at its left carrying the icon and the words to its right.
 * The driver drags the knob right; an accent fill opens behind it as it goes. Past the commit point
 * (`swipeCommitAt`: 60 % of the way, at least 72 pt) a light tick says it will count and the knob
 * springs the rest of the way by itself; dragging back more than 24 pt under the point lets it go
 * again, the knob sliding back to the finger (`SWIPE_CATCH_MS`) and following it from there. Letting
 * go while it is armed, or flicking it (800 pt/s or faster, past 40 % of the way and at least 56 pt),
 * fires `onSwipe` with a success haptic. Only letting go decides: letting go anywhere else springs the
 * knob home and does nothing, and a tap does nothing, so a knock or a brush cannot fire it. The drag
 * runs on the UI thread. A screen reader's double-tap is a deliberate act, so it fires straight
 * away: VoiceOver's arrives as `onAccessibilityTap` (a tap sent to the knob would do nothing), and
 * TalkBack's as the `activate` action.
 *
 * Three chevrons at the right point the way (`ChevronHint`): a wave runs through them unless
 * `hintMotion` is off or Reduce Motion is on. Disabled, the capsule shows at half strength without its chevrons and takes nothing (a drag under
 * way when it greys out springs home). While `busy` the knob stays at the end with a spinner. When `busy` clears (the action failed), or
 * when a swipe's action never goes busy, it springs home after `SWIPE_SETTLE_MS`.
 */
export function SwipeButton({
  label,
  accessibilityLabel,
  accessibilityHint,
  icon,
  colors,
  height = 64,
  busy = false,
  disabled = false,
  onSwipe,
  testID,
  verticalSlop = 16,
  hintMotion = true,
}: SwipeButtonProps) {
  const still = useOsReduceMotion();
  const knob = height - PAD * 2;
  // The knob sits at `x + lag`: `x` is where the drag (or a spring) puts it, `lag` how far it still
  // trails that after letting go of the end, easing to 0 so it never jumps to the finger.
  const x = useSharedValue(0);
  const lag = useSharedValue(0);
  const travel = useSharedValue(0);
  const armed = useSharedValue(false);
  // Swipes so far: the one just made waits a moment for its action to go busy before sliding home.
  const [swipes, setSwipes] = useState(0);
  const inactive = busy || disabled;

  const home = useCallback(() => {
    x.set(withSpring(0, SPRING));
  }, [x]);

  const tick = useCallback(() => {
    haptics.tick();
  }, []);

  const commit = useCallback(() => {
    haptics.success();
    onSwipe();
    setSwipes((n) => n + 1);
  }, [onSwipe]);

  // Busy holds the knob at the end. Not busy, it goes home: after a swipe, once the action has had a
  // moment to go busy (or, having failed, to stop being busy).
  useEffect(() => {
    if (busy) {
      x.set(withTiming(travel.get(), { duration: 160 }));
      return;
    }
    if (swipes === 0) {
      home();
      return;
    }
    const timer = setTimeout(home, SWIPE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [busy, swipes, x, travel, home]);

  const pan = useMemo(
    () =>
      Gesture.Pan()
        .withTestId(testID ? `${testID}-pan` : 'swipe-pan')
        .enabled(!inactive)
        .activeOffsetX(8)
        .failOffsetY([-verticalSlop, verticalSlop])
        .onUpdate((e) => {
          const m = travel.get();
          const nx = Math.min(Math.max(e.translationX, 0), m);
          const at = swipeCommitAt(m);
          if (armed.get()) {
            // Armed: the knob sits at the end until the finger comes well back under the point.
            if (nx >= at - SWIPE_DISARM_PT) return;
            armed.set(false);
            // It slides back from where it is (at or on its way to the end) to the finger.
            lag.set(x.get() + lag.get() - nx);
            lag.set(withTiming(0, { duration: SWIPE_CATCH_MS, easing: Easing.inOut(Easing.quad) }));
            x.set(nx);
            return;
          }
          if (m > 0 && nx >= at) {
            // The magnet: the knob springs on to the end by itself.
            armed.set(true);
            land(x, lag);
            x.set(withSpring(m, SPRING));
            scheduleOnRN(tick);
            return;
          }
          x.set(nx);
        })
        .onEnd((e, success) => {
          const m = travel.get();
          const wasArmed = armed.get();
          armed.set(false);
          const dx = Math.min(Math.max(e.translationX, 0), m);
          const fling = e.velocityX >= SWIPE_FLING_PT_S && dx >= swipeFlingFrom(m);
          land(x, lag);
          if (success && m > 0 && (wasArmed || fling)) {
            x.set(withTiming(m, { duration: 120 }));
            scheduleOnRN(commit);
          } else x.set(withSpring(0, SPRING));
        }),
    [testID, inactive, verticalSlop, travel, x, lag, armed, tick, commit]
  );

  const onLayout = useCallback(
    (e: LayoutChangeEvent) => {
      travel.set(Math.max(0, e.nativeEvent.layout.width - knob - PAD * 2));
    },
    [travel, knob]
  );

  const knobStyle = useAnimatedStyle(() => ({ transform: [{ translateX: x.get() + lag.get() }] }));
  const fillStyle = useAnimatedStyle(() => {
    const at = x.get() + lag.get();
    return { width: at + knob + PAD * 2, opacity: interpolate(at, [0, 24], [0, 1], 'clamp') };
  });
  const labelStyle = useAnimatedStyle(() => {
    const m = travel.get();
    return { opacity: m > 0 ? interpolate(x.get() + lag.get(), [0, m * 0.6], [1, 0], 'clamp') : 1 };
  });

  return (
    <GestureDetector gesture={pan}>
      <View
        testID={testID}
        accessible
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityHint={accessibilityHint}
        accessibilityState={{ disabled: inactive, busy }}
        accessibilityActions={withActivate()}
        onAccessibilityAction={(e) => {
          if (e.nativeEvent.actionName === 'activate' && !inactive) commit();
        }}
        onAccessibilityTap={() => {
          if (!inactive) commit();
        }}
        onLayout={onLayout}
        style={[
          styles.track,
          { height, borderRadius: height / 2, backgroundColor: colors.track, opacity: disabled && !busy ? 0.5 : 1 },
        ]}
      >
        <Animated.View
          pointerEvents="none"
          style={[styles.fill, { borderRadius: height / 2, backgroundColor: colors.fill }, fillStyle]}
        />
        <Animated.View pointerEvents="none" style={[styles.label, { left: knob + PAD * 2, right: PAD + CHEVRONS_W + 10 }, labelStyle]}>
          {label}
        </Animated.View>
        {disabled && !busy ? null : (
          <Animated.View testID={testID ? `${testID}-chevron` : undefined} pointerEvents="none" style={[styles.hint, { right: PAD + 8 }, labelStyle]}>
            <ChevronHint moving={hintMotion && !still && !busy} color={colors.hint} />
          </Animated.View>
        )}
        <Animated.View
          testID={testID ? `${testID}-knob` : undefined}
          pointerEvents="none"
          style={[
            styles.knob,
            { left: PAD, width: knob, height: knob, borderRadius: knob / 2, backgroundColor: colors.knob },
            knobStyle,
          ]}
        >
          {busy ? (
            <ActivityIndicator color={colors.knobInk} />
          ) : (
            <Ionicons name={icon} size={Math.round(knob * 0.5)} color={colors.knobInk} />
          )}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  track: { borderCurve: 'continuous', overflow: 'hidden', justifyContent: 'center' },
  fill: { position: 'absolute', left: 0, top: 0, bottom: 0 },
  label: { position: 'absolute', top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' },
  hint: { position: 'absolute', top: 0, bottom: 0, justifyContent: 'center' },
  knob: { position: 'absolute', alignItems: 'center', justifyContent: 'center', boxShadow: '0px 2px 8px rgba(0, 0, 0, 0.25)' },
});
