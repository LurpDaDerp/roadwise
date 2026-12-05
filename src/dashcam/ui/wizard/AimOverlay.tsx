import { memo, useEffect } from 'react';
import Animated, { interpolateColor, useAnimatedProps, useSharedValue, withTiming } from 'react-native-reanimated';
import Svg, { Ellipse, Path } from 'react-native-svg';

import { useTheme } from '@/ui';

import { AIM_BORDER, AIM_BORDER_GOOD, AIM_INPUT, AIM_SMOOTH_MS, AIM_STOPS } from '../../aim';
import { AIM_SHADE_OPACITY, aimOval, aimShadePath } from '../../aimEllipse';

const AnimatedEllipse = Animated.createAnimatedComponent(Ellipse);

/** The ring's width: wider while the good latch is on, so the verdict never rests on colour alone. */
export const aimRingWidth = (good: boolean, neutral: boolean): number => (good && !neutral ? AIM_BORDER_GOOD : AIM_BORDER);

/**
 * Over the aiming picture, `width` x `height` (the picture's own shape, drawn whole): the oval where
 * the face should be, everything outside it shaded black at `AIM_SHADE_OPACITY`, nothing inside it
 * (no tint, no dimming, no blend), and the aim ring on the oval's edge, drawn just outside it so the
 * inside stays untouched. The ring keeps the old frame's colour logic: it shades from the bad colour
 * through a neutral grey to the good one with DashPal's score (`level`, 0..1), following it over
 * 0.3 s (at once under Reduce Motion), the theme's strong border with no reading (`level` null), and
 * is wider while the good latch is on. Only the ring's colour animates; a new picture never renders
 * this (it is memoised on its own props).
 */
export const AimOverlay = memo(function AimOverlay({ width, height, level, good }: { width: number; height: number; level: number | null; good: boolean }) {
  const th = useTheme();
  const s = useSharedValue(level ?? 0);
  useEffect(() => {
    if (level === null) return;
    s.value = th.reduceMotion ? level : withTiming(level, { duration: AIM_SMOOTH_MS });
  }, [level, th.reduceMotion, s]);
  const neutral = level === null;
  const stops = AIM_STOPS[th.scheme];
  const strong = th.colors.borderStrong;
  const ring = useAnimatedProps(() => ({ stroke: neutral ? strong : interpolateColor(s.value, [...AIM_INPUT], [...stops]) }), [neutral, strong, stops]);
  if (width <= 0 || height <= 0) return null;
  const o = aimOval(width, height);
  const sw = aimRingWidth(good, neutral);
  return (
    <Svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      style={{ position: 'absolute', top: 0, left: 0 }}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      testID="aim-overlay"
    >
      <Path d={aimShadePath(width, height)} fill="#000000" fillOpacity={AIM_SHADE_OPACITY} fillRule="evenodd" testID="aim-shade" />
      <AnimatedEllipse
        cx={o.cx}
        cy={o.cy}
        rx={o.rx + sw / 2}
        ry={o.ry + sw / 2}
        fill="none"
        strokeWidth={sw}
        animatedProps={ring}
        testID="aim-ring"
      />
    </Svg>
  );
});
