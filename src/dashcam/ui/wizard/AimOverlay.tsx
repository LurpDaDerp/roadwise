import { memo, useEffect } from 'react';
import Animated, { interpolateColor, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';

import { useTheme } from '@/ui';

import { AIM_BORDER, AIM_BORDER_GOOD, AIM_INPUT, AIM_SMOOTH_MS, AIM_STOPS } from '../../aim';

/** The frame's width: wider while the good latch is on, so the verdict never rests on colour alone. */
export const aimRingWidth = (good: boolean, neutral: boolean): number => (good && !neutral ? AIM_BORDER_GOOD : AIM_BORDER);

/**
 * Around the aiming picture: a frame along the picture's edges (the box's own rounded corners),
 * nothing on the picture itself. It shades from the bad colour through a neutral grey to the good one
 * with DashPal's score (`level`, 0..1), following it over 0.3 s (at once under Reduce Motion), the
 * theme's strong border with no reading (`level` null), and is wider while the good latch is on. Only
 * its colour animates; a new picture never renders this (it is memoised on its own props).
 */
export const AimOverlay = memo(function AimOverlay({ level, good, radius }: { level: number | null; good: boolean; radius: number }) {
  const th = useTheme();
  const s = useSharedValue(level ?? 0);
  useEffect(() => {
    if (level === null) return;
    s.value = th.reduceMotion ? level : withTiming(level, { duration: AIM_SMOOTH_MS });
  }, [level, th.reduceMotion, s]);
  const neutral = level === null;
  const stops = AIM_STOPS[th.scheme];
  const strong = th.colors.borderStrong;
  const frame = useAnimatedStyle(() => ({ borderColor: neutral ? strong : interpolateColor(s.value, [...AIM_INPUT], [...stops]) }), [neutral, strong, stops]);
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: radius, borderCurve: 'continuous', borderWidth: aimRingWidth(good, neutral) }, frame]}
      testID="aim-frame"
    />
  );
});
