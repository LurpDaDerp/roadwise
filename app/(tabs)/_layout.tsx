import { Ionicons } from '@expo/vector-icons';
import { Tabs, useIsFocused } from 'expo-router';
import type { ComponentProps } from 'react';
import { View, type ColorValue } from 'react-native';

import { useDrive } from '@/drive/useDrive';
import { useIncomingRequestCount } from '@/features/friends/incomingRequests';
import { t } from '@/i18n';
import { SkyBackdrop, SkyScrollProvider, useSkyFocus, useTheme } from '@/ui';
import { FloatingTabBar, tabBadgeText, type FloatingTabBarProps } from '@/ui/nav/FloatingTabBar';

type IconName = ComponentProps<typeof Ionicons>['name'];

function tabIcon(outline: IconName, filled: IconName) {
  return function TabIcon({ color, size, focused }: { color: ColorValue; size: number; focused: boolean }) {
    return <Ionicons name={focused ? filled : outline} size={size} color={color} />;
  };
}

/**
 * The signed-in shell: Home · Analytics · Friends · Profile over the page's sky, with the floating
 * pill tab bar. The Friends tab carries a badge with the number of friend requests waiting for an
 * answer (`useIncomingRequestCount`), and says it. Driving is a full-screen flow outside it (and
 * draws none of the sky). The sky's weather layer runs only while this shell is in front and no
 * drive is recording.
 */
export default function TabsLayout() {
  return (
    <SkyScrollProvider>
      <Shell />
    </SkyScrollProvider>
  );
}

function Shell() {
  const th = useTheme();
  // the sky follows the scroll of the tab in front
  const skyFocus = useSkyFocus();
  const focused = useIsFocused();
  // Nothing moves behind Home while a drive records, even with the driver back on the tabs; the
  // status bar still follows the sky whenever the tabs are in front.
  const recording = useDrive((d) => d.status === 'recording');
  const requests = useIncomingRequestCount();
  const friendsTitle = t('tabs.friends');
  const friendsLabel =
    requests > 0
      ? `${friendsTitle}, ${requests === 1 ? t('tabs.friendRequestsOne') : t('tabs.friendRequestsMany', { count: requests })}`
      : friendsTitle;

  return (
    <View style={{ flex: 1, backgroundColor: th.colors.bg }}>
      <SkyBackdrop active={focused && !recording} front={focused} />
      <Tabs
        tabBar={(props) => <FloatingTabBar {...(props as unknown as FloatingTabBarProps)} />}
        screenOptions={{
          headerShown: false,
          sceneStyle: { backgroundColor: 'transparent' },
        }}
        screenListeners={({ route }) => ({ focus: () => skyFocus(route.name) })}
      >
        <Tabs.Screen name="home" options={{ title: t('tabs.home'), tabBarIcon: tabIcon('home-outline', 'home') }} />
        <Tabs.Screen
          name="analytics"
          options={{ title: t('tabs.analytics'), tabBarIcon: tabIcon('analytics-outline', 'analytics') }}
        />
        <Tabs.Screen
          name="leagues"
          options={{
            title: friendsTitle,
            tabBarIcon: tabIcon('people-outline', 'people'),
            tabBarBadge: tabBadgeText(requests),
            tabBarAccessibilityLabel: friendsLabel,
          }}
        />
        <Tabs.Screen
          name="profile"
          options={{ title: t('tabs.profile'), tabBarIcon: tabIcon('person-circle-outline', 'person-circle') }}
        />
      </Tabs>
    </View>
  );
}
