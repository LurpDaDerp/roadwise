import { useQueryClient } from '@tanstack/react-query';
import { useRouter, type Href } from 'expo-router';
import { useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';

import { invalidateAfterWrite } from '@/data/server/invalidate';
import { callRpc, RpcError } from '@/data/server/rpc';
import { useServerQuery } from '@/data/server/useServerQuery';
import { backOrHome, TopBar } from '@/features/settings/parts';
import type { InviteResult, PublicCard } from '@/features/social/api';
import { friendlyError, isNotFound, NETWORK_ERROR } from '@/features/social/errors';
import { FRIENDS_TAB_HREF, INVITE_CODE_RE, profileHref, USERNAME_RE } from '@/features/social/links';
import { Avatar, Banner, Button, EmptyState, Screen, Text, useTheme } from '@/ui';

import { friendsCopy } from './copy';

const copy = friendsCopy.invite;

/** `peek_friend_invite`: the inviter's card as you see it, and whether it is you or a friend already. */
export interface InvitePeek extends PublicCard {
  self: boolean;
  friend: boolean;
}

/** A malformed code is answered as the server answers an unknown one. */
const NOT_FOUND = friendlyError(new RpcError('invite not found', 'P0002'));

/**
 * `/f/<code>`: a friend's invite link (from their QR code, a shared link, or the scanner). Opening
 * it changes nothing: it shows who the invite is from (`peek_friend_invite`, read only) and asks.
 * "Add <name> as a friend" sends `accept_friend_invite`, which makes the two friends at once (no
 * request for the inviter to answer), then gives way to the new friend's profile, which says so.
 * "Not now" leaves. Your own link says it is yours; a friend's says you're friends already. A
 * refusal (an unknown code, a block, the friend limit) or no connection says why; Try again comes
 * with no connection only.
 */
export function InviteScreen({ code }: { code: string }) {
  const th = useTheme();
  const router = useRouter();
  const qc = useQueryClient();
  const valid = INVITE_CODE_RE.test(code);
  const peek = useServerQuery<InvitePeek>(['friendInvite', 'peek', code], 'peek_friend_invite', { p_code: code }, { enabled: valid });
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const p = peek.data;
  const name = p && typeof p.username === 'string' ? p.username.toLowerCase() : '';
  const toFriends = () => router.replace(FRIENDS_TAB_HREF);
  const toProfile = (added: boolean) => router.replace((added ? `${profileHref(name) as string}?added=1` : profileHref(name)) as Href);

  const add = async () => {
    if (busy.current) return;
    busy.current = true;
    setAdding(true);
    setError(null);
    try {
      const out = await callRpc<InviteResult>('accept_friend_invite', { p_code: code });
      await invalidateAfterWrite(qc, 'accept_friend_invite').catch(() => undefined);
      const added = typeof out?.username === 'string' ? out.username.toLowerCase() : '';
      if (out?.status === 'friends' && USERNAME_RE.test(added)) router.replace(`${profileHref(added) as string}?added=1` as Href);
      else toFriends();
    } catch (e) {
      setError(friendlyError(e));
    } finally {
      busy.current = false;
      setAdding(false);
    }
  };

  let body;
  if (!valid || (peek.isError && isNotFound(peek.error))) {
    body = <Failed message={NOT_FOUND} onFriends={toFriends} />;
  } else if (peek.isError && !p) {
    const message = friendlyError(peek.error);
    body = <Failed message={message} onFriends={toFriends} onRetry={message === NETWORK_ERROR ? () => void peek.refetch() : undefined} />;
  } else if (!p || !USERNAME_RE.test(name)) {
    body = (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: th.space.md }} testID="invite-loading">
        <ActivityIndicator color={th.colors.accent} />
        <Text variant="body" tone="muted">
          {copy.loading}
        </Text>
      </View>
    );
  } else if (p.self) {
    body = <EmptyState icon="person-add-outline" title={copy.selfTitle} body={copy.selfBody} action={{ label: copy.goToFriends, onPress: toFriends }} testID="invite-self" />;
  } else if (p.friend) {
    body = <EmptyState icon="people-outline" title={copy.alreadyTitle(name)} body={copy.alreadyBody} action={{ label: copy.seeProfile, onPress: () => toProfile(false) }} testID="invite-already" />;
  } else {
    body = (
      <View style={{ gap: th.space.lg }} testID="invite-confirm">
        <View style={{ alignItems: 'center', gap: th.space.md, paddingTop: th.space.xl }}>
          <Avatar username={name} size="xl" />
          <Text variant="title2" accessibilityRole="header" style={{ textAlign: 'center' }}>
            {copy.invited(name)}
          </Text>
          <Text variant="body" tone="muted" style={{ textAlign: 'center' }}>
            {copy.addBody}
          </Text>
        </View>
        {error ? <Banner tone="danger" message={error} testID="invite-error" /> : null}
        <Button label={copy.add(name)} icon="person-add" loading={adding} disabled={adding} onPress={() => void add()} testID="invite-add" />
        <Button label={copy.notNow} variant="ghost" disabled={adding} onPress={() => backOrHome(router)} testID="invite-not-now" />
      </View>
    );
  }

  return (
    <Screen testID="invite-screen">
      <TopBar title="" />
      {body}
    </Screen>
  );
}

function Failed({ message, onFriends, onRetry }: { message: string; onFriends: () => void; onRetry?: () => void }) {
  const th = useTheme();
  return (
    <View style={{ gap: th.space.md }}>
      <EmptyState icon="alert-circle-outline" title={copy.failedTitle} body={message} testID="invite-failed" />
      {onRetry ? <Button label={copy.retry} onPress={onRetry} testID="invite-retry" /> : null}
      <Button label={copy.goToFriends} variant={onRetry ? 'secondary' : 'primary'} onPress={onFriends} testID="invite-friends" />
    </View>
  );
}
