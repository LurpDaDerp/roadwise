import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Alert, View } from 'react-native';

import { statsFrom, type StatSums } from '@scoring';
import { AXES } from '@/features/analytics/model';
import { useUnits } from '@/data/queries/units';
import { passengerRidesShown, usePassengerRides } from '@/data/server/passengerRides';
import { recapCopy } from '@/features/drives/copy';
import { formatStat, STAT_LABEL } from '@/features/drives/stats';
import { friendsCopy } from '@/features/friends/copy';
import { useFriendsBoard } from '@/features/leagues/api';
import { backOrHome, TopBar } from '@/features/settings/parts';
import { useHeatmap, useMemberStats, useProfile, useServerAction, type PublicProfile, type Relationship } from '@/features/social/api';
import { isNotFound } from '@/features/social/errors';
import { FRIENDS_TAB_HREF } from '@/features/social/links';
import { ReportSheet } from '@/features/social/ReportSheet';
import { Banner, Button, Card, EmptyState, IconButton, Screen, Sheet, Skeleton, StatTile, Text, useTheme, type IconName } from '@/ui';

import { AchievementBadges } from './AchievementBadges';
import { profileCopy } from './copy';
import { ProfileHeader } from './ProfileHeader';
import { RouteHeatMap } from './RouteHeatMap';

const copy = profileCopy.public;

/** `respond` opens the Friends tab, where an incoming request is answered. */
export type RelationAction = 'send' | 'cancel' | 'respond' | 'remove';

/** The buttons a relationship shows, primary first. Self shows none. */
export function relationshipButtons(rel: Relationship): { label: string; action: RelationAction; variant: 'primary' | 'secondary' | 'ghost'; icon: IconName }[] {
  switch (rel) {
    case 'none':
      return [{ label: copy.addFriend, action: 'send', variant: 'primary', icon: 'person-add' }];
    case 'outgoing':
      return [{ label: copy.requested, action: 'cancel', variant: 'secondary', icon: 'time-outline' }];
    case 'incoming':
      return [{ label: copy.respond, action: 'respond', variant: 'primary', icon: 'people' }];
    case 'friend':
      return [{ label: copy.friends, action: 'remove', variant: 'secondary', icon: 'people' }];
    case 'self':
      return [];
  }
}

const RPC: Record<Exclude<RelationAction, 'respond'>, { fn: string; args: (id: string) => Record<string, unknown> }> = {
  send: { fn: 'send_friend_request', args: (id) => ({ p_user_id: id }) },
  cancel: { fn: 'cancel_friend_request', args: (id) => ({ p_user_id: id }) },
  remove: { fn: 'remove_friend', args: (id) => ({ p_user_id: id }) },
};

function confirm(title: string, body: string | undefined, yes: string, no: string): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(title, body, [
      { text: no, style: 'cancel', onPress: () => resolve(false) },
      { text: yes, style: 'destructive', onPress: () => resolve(true) },
    ], { cancelable: true, onDismiss: () => resolve(false) });
  });
}

/**
 * `/u/<username>`: another driver's card, the friend button for where the two of you are (Add
 * friend, Requested, Friends, or for a request to you "Respond in Friends", which opens the
 * Friends tab where requests are answered), then
 * what a friend sees: their total distance and category scores (always), and the badges, 30-day stats and heat map they share,
 * each only when they turned it on. A friend's passenger rides this month show under the buttons
 * whatever they share, when there are any. Report / Block. Not found and blocked look the same.
 */
export function PublicProfileScreen({ username, added = false }: { username: string; added?: boolean }) {
  const th = useTheme();
  const router = useRouter();
  const profile = useProfile(username);
  const action = useServerAction();
  const [menu, setMenu] = useState(false);
  const [reporting, setReporting] = useState(false);
  // Report from the menu opens once the menu sheet has gone (iOS shows one modal at a time).
  const [reportNext, setReportNext] = useState(false);
  const p = profile.data;
  const sees = p !== undefined && (p.relationship === 'friend' || p.relationship === 'self');
  const passengerRides = passengerRidesShown(usePassengerRides(p?.user_id ?? null, { enabled: sees }));
  // Total distance comes from the friends board, which lists you and every friend.
  const board = useFriendsBoard();
  const totalMiles = sees ? (board.data?.find((r) => r.user_id === p.user_id)?.miles_total ?? null) : null;

  const relate = async (a: RelationAction) => {
    if (!p) return;
    if (a === 'respond') {
      router.navigate(FRIENDS_TAB_HREF);
      return;
    }
    if (a === 'cancel' && !(await confirm(copy.cancelTitle(p.username), undefined, copy.cancelRequest, copy.keep))) return;
    if (a === 'remove' && !(await confirm(copy.removeTitle(p.username), copy.removeBody, copy.remove, copy.keep))) return;
    await action.run(RPC[a].fn, RPC[a].args(p.user_id));
  };

  const block = async () => {
    if (!p) return;
    setMenu(false);
    if (!(await confirm(copy.blockTitle(p.username), copy.blockBody, copy.block, copy.cancel))) return;
    if (await action.run('block_user', { p_user_id: p.user_id })) backOrHome(router);
  };

  if (!p) {
    const gone = profile.isError && isNotFound(profile.error);
    return (
      <Screen testID="public-profile-screen">
        <TopBar title="" />
        {gone || (!profile.isLoading && !profile.isError && profile.fetchStatus === 'idle') ? (
          <EmptyState icon="person-outline" title={copy.notFound} body={copy.notFoundBody} testID="public-profile-not-found" />
        ) : profile.isError ? (
          <Banner tone="danger" message={profileCopy.loadError} action={{ label: profileCopy.retry, onPress: () => void profile.refetch() }} />
        ) : (
          <Skeleton width="100%" height={240} radius={th.radius.card} />
        )}
      </Screen>
    );
  }

  const others = p.relationship !== 'self';
  return (
    <Screen scroll testID="public-profile-screen">
      <TopBar
        title=""
        trailing={others ? <IconButton icon="ellipsis-horizontal" accessibilityLabel={copy.more} onPress={() => setMenu(true)} testID="profile-more" /> : undefined}
      />
      <ProfileHeader username={p.username} safetyRating={p.safety_rating} ranked={p.ranked} totalMiles={totalMiles} />
      {/* Arrived from their invite link (`/f/<code>`): say it worked. */}
      {added && p.relationship === 'friend' ? <Banner tone="success" message={friendsCopy.invite.added(p.username)} testID="invite-added" /> : null}
      {action.error ? <Banner tone="danger" message={action.error} testID="relationship-error" /> : null}
      <RelationshipButtons rel={p.relationship} pending={action.pending !== null} onPress={(a) => void relate(a)} />
      {sees && passengerRides !== null ? (
        <Text variant="subhead" tone="muted" testID="public-passenger-rides">
          {recapCopy.passengerRides(passengerRides)}
        </Text>
      ) : null}

      {p.scores ? <CategoriesCard scores={p.scores} /> : null}

      {/* A friend who keeps their badges to themselves sends none: no card, rather than three locks. */}
      {!others || p.achievements.length > 0 ? (
        <Card>
          <Text variant="headline">{profileCopy.achievements.title}</Text>
          <AchievementBadges unlocked={p.achievements} testID="public-achievements" />
        </Card>
      ) : null}

      {p.can_view_stats && others ? <MemberStats profile={p} /> : null}
      {p.can_view_heatmap && others ? <MemberHeatmap userId={p.user_id} /> : null}

      <Sheet
        visible={menu}
        onClose={() => setMenu(false)}
        onDismiss={() => {
          if (!reportNext) return;
          setReportNext(false);
          setReporting(true);
        }}
        title={p.username}
        testID="profile-menu"
      >
        <Button
          label={copy.report}
          icon="flag-outline"
          variant="secondary"
          onPress={() => {
            setReportNext(true);
            setMenu(false);
          }}
          testID="profile-report"
        />
        <Button label={copy.block} icon="ban-outline" variant="destructive" onPress={() => void block()} testID="profile-block" />
      </Sheet>
      <ReportSheet visible={reporting} onClose={() => setReporting(false)} targetId={p.user_id} name={p.username} />
    </Screen>
  );
}

export function RelationshipButtons({ rel, pending, onPress }: { rel: Relationship; pending: boolean; onPress: (a: RelationAction) => void }) {
  const th = useTheme();
  const buttons = relationshipButtons(rel);
  if (buttons.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', gap: th.space.sm }}>
      {buttons.map((b) => (
        <Button
          key={b.action}
          label={b.label}
          icon={b.icon}
          variant={b.variant}
          disabled={pending}
          onPress={() => onPress(b.action)}
          style={{ flex: 1 }}
          testID={`relationship-${b.action}`}
        />
      ))}
    </View>
  );
}

/** A friend's category scores in radar order, Phone use among them, whole numbers ("—" where unscored). */
function CategoriesCard({ scores }: { scores: NonNullable<PublicProfile['scores']> }) {
  const th = useTheme();
  const c = profileCopy.categories;
  return (
    <Card testID="public-categories">
      <Text variant="headline" accessibilityRole="header">
        {c.title}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: th.space.md }}>
        {AXES.map((a) => {
          const s = scores[a.key] ?? null;
          return (
            <View key={a.key} style={{ width: '50%', gap: 2 }} accessible accessibilityLabel={c.spoken(a.label, s)} testID={`public-category-${a.key}`}>
              <Text variant="stat">{s === null ? c.noScore : String(Math.round(s))}</Text>
              <Text variant="label" tone="muted">
                {a.label}
              </Text>
            </View>
          );
        })}
      </View>
    </Card>
  );
}

function MemberStats({ profile }: { profile: PublicProfile }) {
  const th = useTheme();
  const units = useUnits();
  const stats = useMemberStats(profile.user_id, true);
  const sums: StatSums | undefined = stats.data;
  const home = sums ? statsFrom(sums).filter((s) => s.home) : [];
  return (
    <Card testID="member-stats">
      <Text variant="headline">{copy.stats}</Text>
      {!sums && stats.isError && !stats.isFetching ? (
        // A failed read says so with a retry instead of loading forever.
        <Banner
          tone="danger"
          message={profileCopy.loadError}
          action={{ label: profileCopy.retry, onPress: () => void stats.refetch() }}
          testID="member-stats-error"
        />
      ) : !sums ? (
        <Skeleton width="100%" height={80} testID="member-stats-loading" />
      ) : sums.drives === 0 ? (
        <Text variant="subhead" tone="muted">
          {copy.statsEmpty}
        </Text>
      ) : (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: th.space.lg }}>
          {home.map((s) => {
            // The same rounding and units as Home's stats card.
            const shown = formatStat(s, units);
            return (
              <View key={s.id} style={{ width: '50%' }}>
                <StatTile
                  label={STAT_LABEL[s.id]}
                  value={shown.value}
                  unit={shown.unit}
                  health={s.color}
                  higherIsBetter={s.id === 'clean'}
                />
              </View>
            );
          })}
        </View>
      )}
    </Card>
  );
}

function MemberHeatmap({ userId }: { userId: string }) {
  const heat = useHeatmap(userId, true);
  const lines = (heat.data ?? []).map((r) => r.polyline);
  if (heat.isLoading) return <Skeleton width="100%" height={240} />;
  if (lines.length === 0) return null;
  return (
    <Card padded={false} testID="member-heatmap">
      <RouteHeatMap polylines={lines} height={260} />
    </Card>
  );
}
