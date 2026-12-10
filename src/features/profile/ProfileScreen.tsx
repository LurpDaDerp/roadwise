import { useRouter, type Href } from 'expo-router';
import { RefreshControl, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { SafeAreaView } from 'react-native-safe-area-context';

import { useStatSums } from '@/data/queries';
import { useMySummary } from '@/data/server/summary';
import { usePullRefresh } from '@/features/leagues/components';
import { LinkRow, Section } from '@/features/settings/parts';
import { SETTINGS_HREFS } from '@/features/settings/routes';
import { WRAPPED_ARCHIVE_HREF } from '@/features/social/links';
import { Banner, Card, ScreenTitle, SectionHeader, Skeleton, useReadableLayout, useSkyScrollHandler, useTheme } from '@/ui';

import { AchievementBadges } from './AchievementBadges';
import { PROFILE_BADGES } from './achievements';
import { profileCopy as copy } from './copy';
import { ProfileHeader } from './ProfileHeader';

export const PROFILE_HREFS = {
  achievements: '/achievements' as Href,
  friends: '/friends' as Href,
  heatmap: '/heatmap' as Href,
  wrapped: WRAPPED_ARCHIVE_HREF,
} as const;

/**
 * The Profile tab: your card (the public one, plus the week's change and your
 * all-time totals), six of the achievements, then everything about you and your account: friends,
 * who can see your heat map, how scores work, settings, account and blocked users. It sits on the
 * page sky, so the title uses the white sky ink and the pull-to-refresh spinner does too. Like
 * every tab, it scrolls below the status bar (clipped at the safe area), never under it.
 */
export function ProfileScreen() {
  const th = useTheme();
  const router = useRouter();
  const summary = useMySummary();
  // All kept drives on this phone (restore fills them in on sign-in).
  const totals = useStatSums(null);
  const data = summary.data;
  // the sky behind the tabs scrolls with Profile
  const onScroll = useSkyScrollHandler();
  // 0 on a phone; a large window keeps the page to its centred column.
  const { margin } = useReadableLayout();
  // The spinner shows for the driver's own pull only, until its reads are done: a background
  // refetch (a focus, a profile edit, a settled drive) would show it and move the page with nobody pulling.
  const pull = usePullRefresh(() => Promise.allSettled([summary.refetch(), totals.refetch()]));

  return (
    <SafeAreaView style={{ flex: 1 }} edges={['top', 'left', 'right']} testID="profile-safe-area">
      <Animated.ScrollView
        testID="profile-screen"
        style={{ flex: 1 }}
        onScroll={onScroll}
        scrollEventThrottle={16}
        contentContainerStyle={{ padding: th.space.lg, paddingHorizontal: th.space.lg + margin, gap: th.space.xl }}
        refreshControl={
          <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={th.onSky.text} />
        }
      >
        <ScreenTitle onSky testID="profile-title">
          {copy.tab}
        </ScreenTitle>

        {data && data.profile.username ? (
          <ProfileHeader
            testID="profile-card"
            username={data.profile.username}
            safetyRating={data.progress.safety_rating}
            ranked={data.progress.ranked}
            own={{
              ratingTrend: data.progress.rating_trend,
              miles90d: data.progress.miles_90d,
              totals: {
                drives: totals.data?.drives ?? 0,
                miles: totals.data?.miles ?? 0,
                durationS: totals.data?.durationS ?? 0,
              },
            }}
          />
        ) : summary.isError ? (
          <Banner
            tone="danger"
            message={copy.loadError}
            action={{ label: copy.retry, onPress: () => void summary.refetch() }}
            testID="profile-load-error"
          />
        ) : (
          <Skeleton width="100%" height={240} radius={th.radius.card} />
        )}

        <View style={{ gap: th.space.md }}>
          <SectionHeader
            title={copy.achievements.title}
            action={{ label: copy.achievements.seeAll, onPress: () => router.push(PROFILE_HREFS.achievements) }}
          />
          <Card onPress={() => router.push(PROFILE_HREFS.achievements)} accessibilityLabel={copy.achievements.title} testID="profile-achievements">
            {/* Never shown as locked before the summary is here (the card above says when it can't load). */}
            {data ? <AchievementBadges unlocked={data.achievements} limit={PROFILE_BADGES} /> : <Skeleton width="100%" height={88} radius={th.radius.md} testID="profile-achievements-loading" />}
          </Card>
        </View>

        <Section>
          <LinkRow icon="school-outline" title={copy.rows.permit.title} subtitle={copy.rows.permit.subtitle} onPress={() => router.push(SETTINGS_HREFS.permit)} testID="profile-permit" />
          <LinkRow
            icon="people-outline"
            title={copy.rows.friends.title}
            subtitle={copy.rows.friends.subtitle}
            onPress={() => router.push(PROFILE_HREFS.friends)}
            testID="profile-friends"
          />
          <LinkRow icon="sparkles-outline" title={copy.rows.wrapped.title} subtitle={copy.rows.wrapped.subtitle} onPress={() => router.push(PROFILE_HREFS.wrapped)} testID="profile-wrapped" />
          <LinkRow icon="map-outline" title={copy.rows.heatmap.title} subtitle={copy.rows.heatmap.subtitle} onPress={() => router.push(PROFILE_HREFS.heatmap)} testID="profile-heatmap" />
          <LinkRow icon="help-circle-outline" title={copy.rows.how.title} subtitle={copy.rows.how.subtitle} onPress={() => router.push(SETTINGS_HREFS.howScoresWork)} testID="profile-how" />
        </Section>

        <Section>
          <LinkRow icon="settings-outline" title={copy.rows.settings.title} subtitle={copy.rows.settings.subtitle} onPress={() => router.push(SETTINGS_HREFS.root)} testID="profile-settings" />
          <LinkRow icon="person-circle-outline" title={copy.rows.account.title} subtitle={copy.rows.account.subtitle} onPress={() => router.push(SETTINGS_HREFS.account)} testID="profile-account" />
          <LinkRow icon="ban-outline" title={copy.rows.blocked.title} subtitle={copy.rows.blocked.subtitle} onPress={() => router.push(SETTINGS_HREFS.blocked)} testID="profile-blocked" />
        </Section>
      </Animated.ScrollView>
    </SafeAreaView>
  );
}
