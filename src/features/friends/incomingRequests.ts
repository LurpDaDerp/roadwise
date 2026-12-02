/**
 * How many friend requests wait for the driver's answer: the Friends tab's badge.
 *
 * It reads the same `list_friends` cache the Friends tab and `/friends` read, so an answer there
 * (which invalidates it) moves the badge at once. Kept fresh without polling: the tab shell's
 * focus (`useServerQuery`), the app coming to the front (only when the last read is older than
 * the server-data stale time, so a Face ID sheet or Control Center costs nothing), and a
 * friend-request push that arrives while the app is open (`data.url` `/friends`). No timer.
 */
import { useQueryClient } from '@tanstack/react-query';
import * as Notifications from 'expo-notifications';
import { useEffect, useRef } from 'react';
import { AppState } from 'react-native';

import { invalidateRoots } from '@/data/server/invalidate';
import { useFriends } from '@/features/social/api';

/** The friend-request push's `data.url` (`supabase/functions/_shared/push_copy.ts`). */
const FRIEND_REQUEST_URL = '/friends';

/** Whether a notification's `data` is the friend-request push's. */
export function isFriendRequestPush(data: unknown): boolean {
  return typeof data === 'object' && data !== null && (data as Record<string, unknown>).url === FRIEND_REQUEST_URL;
}

export function useIncomingRequestCount(): number {
  const qc = useQueryClient();
  const friends = useFriends();
  const latest = useRef(friends);
  useEffect(() => {
    latest.current = friends;
  });

  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => {
      const q = latest.current;
      if (s === 'active' && q.isStale && !q.isFetching) void q.refetch().catch(() => undefined);
    });
    return () => sub.remove();
  }, []);

  useEffect(() => {
    const sub = Notifications.addNotificationReceivedListener((n) => {
      let data: unknown = null;
      try {
        data = n.request.content.data;
      } catch {
        return;
      }
      if (isFriendRequestPush(data)) void invalidateRoots(qc, ['friends', 'profile']).catch(() => undefined);
    });
    return () => sub.remove();
  }, [qc]);

  return friends.data ? friends.data.incoming.filter((c) => !!c.username).length : 0;
}
