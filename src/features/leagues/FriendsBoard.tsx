import { RANKED_MIN_MILES } from '@scoring';
import { useRouter } from 'expo-router';
import { useMemo } from 'react';
import { FlatList, RefreshControl, View } from 'react-native';

import { useUnits } from '@/data/queries/units';
import { AXES } from '@/features/analytics/model';
import { useFriends } from '@/features/social/api';
import { distanceIn, formatDistance, formatDistanceProgress, type Units } from '@/lib/units';
import { Card, EmptyState, useTheme } from '@/ui';

import { useFriendsBoard } from './api';
import { BoardNote, BoardRow, ListSkeleton, LoadFailed, RefreshFailedNote, RowSeparator, usePullRefresh } from './components';
import { leaguesCopy } from './copy';
import { rankFriendsBoard, ratingText, type RankedFriendRow } from './model';
import { namedRequests, PendingRequests } from './PendingRequests';
import { FRIENDS_ADD_HREF, profileHref } from './routes';

const copy = leaguesCopy.friends;

/** A distance on the board: whole numbers from 10 up, one decimal under. */
const boardDistance = (miles: number, units: Units): string => formatDistance(miles, units, { digits: distanceIn(miles, units) >= 10 ? 0 : 1 });

/**
 * The line under a driver's name: their 90-day distance (or how far they are from a rating) and
 * their total distance, "128 mi in 90 days · 1,240 mi total". An older server may leave either out.
 */
export function boardSubtitle(r: Pick<RankedFriendRow, 'rank' | 'miles_90d' | 'miles_total'>, units: Units): string | undefined {
  const parts: string[] = [];
  if (r.miles_90d !== null && r.miles_90d !== undefined) {
    if (r.rank !== null) parts.push(copy.miles(boardDistance(r.miles_90d, units)));
    else {
      const p = formatDistanceProgress(r.miles_90d, RANKED_MIN_MILES, units);
      parts.push(copy.toRating(`${p.done} of ${p.target} ${units}`));
    }
  }
  if (r.miles_total !== null && r.miles_total !== undefined) parts.push(copy.total(boardDistance(r.miles_total, units)));
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/** The driver's category scores in radar order, the unscored ones left out: "Acceleration 92 · Braking 88". Nothing with none. */
export function boardScores(r: Pick<RankedFriendRow, 'scores'>): string | undefined {
  const s = r.scores;
  if (!s) return undefined;
  const parts = AXES.flatMap((a) => {
    const v = s[a.key];
    return v === null || v === undefined ? [] : [copy.score(a.label, Math.round(v))];
  });
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

/**
 * The Friends tab's board: the friend requests waiting on someone (`PendingRequests`, only when
 * there are any), then you and your friends, ranked by Safety Rating over the last 90 days, each
 * with their distance and category scores. A pull reads both again.
 */
export function FriendsBoard() {
  const t = useTheme();
  const router = useRouter();
  const units = useUnits();
  const q = useFriendsBoard();
  const friends = useFriends();
  const pull = usePullRefresh(() => Promise.allSettled([q.refetch(), friends.refetch()]));
  const rows = useMemo(() => (q.data ? rankFriendsBoard(q.data) : []), [q.data]);
  const anyUnrated = rows.some((r) => r.rank === null);
  const waiting = namedRequests(friends.data);
  const pending = waiting.incoming.length + waiting.outgoing.length > 0;

  if (q.data === undefined) {
    return (
      <View style={{ padding: t.space.lg, gap: t.space.md }}>
        <PendingRequests />
        {q.isError ? <LoadFailed onRetry={() => void q.refetch()} /> : <ListSkeleton />}
      </View>
    );
  }

  return (
    <FlatList
      testID="friends-board"
      data={rows}
      keyExtractor={(r) => r.user_id}
      contentContainerStyle={{ padding: t.space.lg }}
      ItemSeparatorComponent={RowSeparator}
      ListHeaderComponent={
        pending || q.isError ? (
          <View style={{ gap: t.space.md, paddingBottom: t.space.md }}>
            <PendingRequests />
            {q.isError ? <RefreshFailedNote /> : null}
          </View>
        ) : null
      }
      refreshControl={<RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} tintColor={t.onSky.text} />}
      renderItem={({ item }) => {
        const rated = item.rank !== null;
        return (
          <BoardRow
            rank={item.rank}
            username={item.username}
            subtitle={boardSubtitle(item, units)}
            detail={boardScores(item)}
            value={rated ? ratingText(item.value, item.ranked) : '—'}
            valueLabel={rated ? undefined : copy.noRatingSpoken}
            me={item.is_me}
            onPress={() => router.push(profileHref(item.username))}
            testID={`friend-row-${item.username}`}
          />
        );
      }}
      ListFooterComponent={
        <View style={{ gap: t.space.lg, paddingTop: t.space.lg }}>
          {rows.length > 0 ? <BoardNote testID="friends-caption">{anyUnrated ? `${copy.caption}. ${copy.unratedNote(units)}` : copy.caption}</BoardNote> : null}
          {rows.length <= 1 ? (
            <Card padded={false}>
              <EmptyState
                icon="people"
                title={copy.emptyTitle}
                body={copy.emptyBody}
                action={{ label: copy.emptyAction, onPress: () => router.push(FRIENDS_ADD_HREF) }}
                testID="friends-empty"
              />
            </Card>
          ) : null}
        </View>
      }
    />
  );
}
