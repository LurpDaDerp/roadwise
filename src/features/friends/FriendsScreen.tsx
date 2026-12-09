import { useRouter, type Href } from 'expo-router';
import { RefreshControl, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { usePullRefresh } from '@/features/leagues/components';
import { Section, TopBar } from '@/features/settings/parts';
import { useFriends, type PublicCard } from '@/features/social/api';
import { profileHref } from '@/features/social/links';
import { Avatar, Banner, Button, EmptyState, ListRow, Skeleton, useReadableLayout, useTheme } from '@/ui';

import { friendsCopy as copy } from './copy';

export const ADD_FRIENDS_HREF = '/friends/add' as Href;

const subtitle = (c: PublicCard) => copy.rating(c.ranked ? c.safety_rating : null);

/**
 * `/friends` (Profile's Friends row): everyone you're friends with, newest first. Tapping
 * anyone opens their profile, where a friend can be removed. Friend requests are answered on the
 * Friends tab.
 */
export function FriendsScreen() {
  const th = useTheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  // 0 on a phone; a large window keeps the page to its centred column.
  const { margin } = useReadableLayout();
  const friends = useFriends();
  // The spinner shows for the driver's own pull only: a background refetch (a focus) would show it
  // and move the page with nobody pulling.
  const pull = usePullRefresh(friends.refetch);
  // Without any card that has no username: it could not be shown or opened.
  const list = friends.data ? friends.data.friends.filter((c) => !!c.username) : undefined;

  return (
    <ScrollView
      testID="friends-screen"
      style={{ flex: 1, backgroundColor: th.colors.bg }}
      contentContainerStyle={{ padding: th.space.lg, paddingHorizontal: th.space.lg + margin, paddingTop: th.space.lg + insets.top, paddingBottom: th.space.lg + insets.bottom, gap: th.space.xl }}
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={th.colors.accent} />}
    >
      <TopBar title={copy.title} />
      <Button label={copy.add} icon="person-add" onPress={() => router.push(ADD_FRIENDS_HREF)} testID="friends-add" />

      {!list ? (
        friends.isError ? (
          <Banner tone="danger" message={copy.loadError} action={{ label: copy.retry, onPress: () => void friends.refetch() }} testID="friends-load-error" />
        ) : (
          <Skeleton width="100%" height={120} />
        )
      ) : list.length === 0 ? (
        <EmptyState icon="people-outline" title={copy.empty} body={copy.emptyBody} testID="friends-empty" />
      ) : (
        <Section title={`${copy.friends} · ${list.length}`} testID="friends-list">
          {list.map((c) => (
            <ListRow
              key={c.user_id}
              title={c.username}
              subtitle={subtitle(c)}
              leading={<Avatar username={c.username} size="md" />}
              onPress={() => router.push(profileHref(c.username))}
              testID={`friend-${c.username}`}
            />
          ))}
        </Section>
      )}
    </ScrollView>
  );
}
