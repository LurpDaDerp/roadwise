import type { MeritTier } from '@scoring';
import { useEffect, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { cancelAnimation, Easing, useAnimatedStyle, useSharedValue, withTiming, type SharedValue } from 'react-native-reanimated';

import { MERIT_REVEAL, type BurstParams } from './meritReveal';

type Piece = { vx: number; vy: number; w: number; h: number; radius: number; color: string; life: number; spin: number; turn: number };

/** A small seeded generator, so a tier's burst is the same every time (and in tests). */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

/** The pieces of a burst: each its launch, size, shape, colour, life and spin. */
export function burstPieces(b: BurstParams, light: boolean, seed: number): Piece[] {
  const rnd = seeded(seed);
  const between = (lo: number, hi: number) => lo + (hi - lo) * rnd();
  const colors = light ? b.lightColors : b.colors;
  return Array.from({ length: b.count }, (_, i) => {
    const angle = ((b.cone >= 360 ? between(0, 360) : 90 + between(-b.cone / 2, b.cone / 2)) * Math.PI) / 180;
    const speed = between(b.speed[0], b.speed[1]);
    const r = rnd();
    const shape = r < b.shapes.strip ? 'strip' : r < b.shapes.strip + b.shapes.dot ? 'dot' : 'spark';
    const size = shape === 'spark' ? between(6, 8) : between(3, 4);
    return {
      vx: Math.cos(angle) * speed,
      vy: -Math.sin(angle) * speed,
      w: shape === 'strip' ? 3 : size,
      h: shape === 'strip' ? 7 : size,
      radius: shape === 'dot' ? size / 2 : shape === 'strip' ? 1.5 : 1,
      color: colors[i % colors.length]!,
      life: between(b.life[0], b.life[1]),
      spin: between(-b.spin, b.spin),
      turn: shape === 'spark' ? 45 : between(0, 180),
    };
  });
}

function Bit({ piece, clock, gravity }: { piece: Piece; clock: SharedValue<number>; gravity: number }) {
  const style = useAnimatedStyle(() => {
    const ms = clock.get();
    const s = ms / 1000;
    const k = ms / piece.life;
    return {
      opacity: k >= 1 ? 0 : k < 0.6 ? 1 : 1 - (k - 0.6) / 0.4,
      transform: [
        { translateX: piece.vx * s - piece.w / 2 },
        { translateY: piece.vy * s + 0.5 * gravity * s * s - piece.h / 2 },
        { rotate: `${piece.turn + piece.spin * Math.min(1, k)}deg` },
      ],
    };
  });
  return <Animated.View style={[{ position: 'absolute', left: 0, top: 0, width: piece.w, height: piece.h, borderRadius: piece.radius, backgroundColor: piece.color }, style]} />;
}

/**
 * The landing's burst (tiers 4 and 5, `MERIT_REVEAL`): small pieces thrown from `origin` (behind
 * the score), falling and fading out. One UI-thread clock drives them all; it plays once on mount
 * and the parent unmounts it when `onDone` fires. Decoration only, never touchable, hidden from
 * screen readers.
 */
export function MeritBurst({ tier, light, origin, onDone }: { tier: MeritTier; light: boolean; origin: { x: number; y: number }; onDone: () => void }) {
  const b = MERIT_REVEAL[tier].burst;
  const pieces = useMemo(() => (b ? burstPieces(b, light, tier * 7919) : []), [b, light, tier]);
  const clock = useSharedValue(0);
  const longest = b ? b.life[1] : 0;
  useEffect(() => {
    clock.set(withTiming(longest, { duration: longest, easing: Easing.linear }));
    const id = setTimeout(onDone, longest);
    return () => {
      clearTimeout(id);
      cancelAnimation(clock);
    };
    // Plays once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (!b) return null;
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[StyleSheet.absoluteFill, { overflow: 'visible' }]}
      testID="merit-burst"
    >
      <View style={{ position: 'absolute', left: origin.x, top: origin.y }}>
        {pieces.map((p, i) => (
          <Bit key={i} piece={p} clock={clock} gravity={b.gravity} />
        ))}
      </View>
    </View>
  );
}
