import { LinearGradient } from 'expo-linear-gradient';
import { useState, type ReactNode } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import Animated, { LinearTransition } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useReadableLayout } from '../layout';
import { withAlpha } from '../sky/color';
import { useTheme } from '../theme';

/** The slice of React Navigation's tab-bar props this bar reads. */
export type FloatingTabBarProps = {
  state: { index: number; routes: readonly { key: string; name: string; params?: object }[] };
  descriptors: Record<
    string,
    {
      options: {
        title?: string;
        tabBarAccessibilityLabel?: string;
        tabBarButtonTestID?: string;
        /** A short count drawn on the icon's corner ("3", "9+"); nothing when unset. The label says it. */
        tabBarBadge?: string | number;
        tabBarIcon?: (p: { focused: boolean; color: string; size: number }) => ReactNode;
      };
    }
  >;
  navigation: {
    emit: (e: { type: 'tabPress' | 'tabLongPress'; target: string; canPreventDefault?: boolean }) => { defaultPrevented?: boolean };
    navigate: (name: string, params?: object) => void;
  };
  insets: { bottom: number };
};

/** A tab badge's text: nothing at 0, the count up to 9, then "9+". */
export function tabBadgeText(count: number): string | undefined {
  if (!(count > 0)) return undefined;
  return count > 9 ? '9+' : String(Math.floor(count));
}

/** The pill's height and the disc that marks the current tab. */
export const TAB_BAR_HEIGHT = 64;
const DISC = 48;
const SIDE = 24;
/** The badge: its height (and least width), and its red, the same in light and dark (white reads on it at 4.5:1 and more). */
const BADGE = 18;
const BADGE_FILL = '#D92D20';

/**
 * The tab bar: an ink pill floating over the bottom of the page (charcoal in dark), one icon per
 * tab, the current tab on a paper disc that slides between them. Icons only on screen; each tab
 * speaks its name, its role and whether it is selected. A tab's badge (`tabBarBadge`) is a small
 * red count on its icon's top-right corner, ringed in the pill's colour; the tab's accessibility
 * label carries its meaning. It sits in its own band below the screens, with a short fade above
 * it, so no screen needs to pad around it.
 */
export function FloatingTabBar({ state, descriptors, navigation, insets }: FloatingTabBarProps) {
  const t = useTheme();
  const c = t.colors;
  const light = t.scheme === 'light';
  // Dark draws a hairline round the pill. The tabs share the space inside it, and the disc is placed
  // from inside it, so both the slot and the disc's top leave the hairline out.
  const border = light ? 0 : 1;
  const pill = light ? c.primary : c.surfaceRaised;
  const disc = light ? c.onPrimary : c.primary;
  const onDisc = light ? c.primary : c.onPrimary;
  const idle = light ? '#A9A9B0' : c.textMuted;
  // The pill's width less its padding. The hairline comes off at render, so a switch of look needs no new layout.
  const [width, setWidth] = useState(0);
  const inner = width - 2 * border;
  const slot = state.routes.length > 0 && inner > 0 ? inner / state.routes.length : 0;
  // The disc's place is plain layout, under the current tab from the render that selects it; the
  // spring is a layout transition from the old place. The current icon is drawn for the disc, so a
  // transition that fails to run lands the disc at once rather than leaving that icon on the pill.
  const spring = t.motion.spring.snappy;
  const slide = t.reduceMotion ? undefined : LinearTransition.springify().damping(spring.damping).stiffness(spring.stiffness).mass(spring.mass);
  // Held upright, the pill keeps clear of a side safe area (an iPhone Duo's outer camera; 0 on
  // every other upright phone); a phone turned sideways keeps its old 24 pt sides. On a large window
  // it keeps to the page's centred column (0 on a phone either way up).
  const safe = useSafeAreaInsets();
  const win = useWindowDimensions();
  const upright = win.height > win.width;
  const sideL = upright ? safe.left : 0;
  const sideR = upright ? safe.right : 0;
  const { margin } = useReadableLayout();

  return (
    <View
      style={{
        paddingBottom: Math.max(insets.bottom, t.space.md),
        paddingTop: t.space.sm,
        paddingLeft: SIDE + sideL + margin,
        paddingRight: SIDE + sideR + margin,
      }}
    >
      {/* A short fade so content scrolling under the band dissolves instead of being cut. */}
      <LinearGradient
        pointerEvents="none"
        colors={[withAlpha(c.bg, 0), c.bg]}
        style={{ position: 'absolute', left: 0, right: 0, top: -20, height: 28 }}
      />
      <View
        accessibilityRole="tablist"
        testID="tab-bar"
        onLayout={(e) => setWidth(e.nativeEvent.layout.width - 16)}
        style={{
          height: TAB_BAR_HEIGHT,
          borderRadius: TAB_BAR_HEIGHT / 2,
          borderCurve: 'continuous',
          backgroundColor: pill,
          borderWidth: border,
          borderColor: c.border,
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 8,
          boxShadow: light ? '0px 10px 30px rgba(17, 17, 19, 0.22)' : '0px 10px 30px rgba(0, 0, 0, 0.5)',
        }}
      >
        {slot > 0 ? (
          <Animated.View
            pointerEvents="none"
            layout={slide}
            testID="tab-disc"
            style={{
              position: 'absolute',
              left: 8 + state.index * slot + (slot - DISC) / 2,
              top: (TAB_BAR_HEIGHT - 2 * border - DISC) / 2,
              width: DISC,
              height: DISC,
              borderRadius: DISC / 2,
              backgroundColor: disc,
            }}
          />
        ) : null}
        {state.routes.map((route, i) => {
          const focused = state.index === i;
          const o = descriptors[route.key]?.options ?? {};
          const label = o.title ?? route.name;
          const onPress = () => {
            const e = navigation.emit({ type: 'tabPress', target: route.key, canPreventDefault: true });
            if (!focused && !e.defaultPrevented) navigation.navigate(route.name, route.params);
          };
          return (
            <Pressable
              key={route.key}
              accessibilityRole="tab"
              accessibilityLabel={o.tabBarAccessibilityLabel ?? label}
              accessibilityState={{ selected: focused }}
              testID={o.tabBarButtonTestID ?? `tab-${route.name}`}
              onPress={onPress}
              onLongPress={() => navigation.emit({ type: 'tabLongPress', target: route.key })}
              style={({ pressed }) => ({ flex: 1, height: TAB_BAR_HEIGHT, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.7 : 1 })}
            >
              <View>
                {o.tabBarIcon?.({ focused, color: focused ? onDisc : idle, size: 22 })}
                {o.tabBarBadge !== undefined && o.tabBarBadge !== '' ? (
                  <View
                    pointerEvents="none"
                    accessible={false}
                    importantForAccessibility="no-hide-descendants"
                    testID={`tab-badge-${route.name}`}
                    style={{
                      position: 'absolute',
                      top: -7,
                      left: 13,
                      minWidth: BADGE,
                      height: BADGE,
                      paddingHorizontal: 4,
                      borderRadius: BADGE / 2,
                      borderWidth: 2,
                      borderColor: focused ? disc : pill,
                      backgroundColor: BADGE_FILL,
                      alignItems: 'center',
                      justifyContent: 'center',
                    }}
                  >
                    <Text allowFontScaling={false} style={{ color: '#FFFFFF', fontSize: 10, lineHeight: 12, fontWeight: '700', fontVariant: ['tabular-nums'] }}>
                      {String(o.tabBarBadge)}
                    </Text>
                  </View>
                ) : null}
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}
