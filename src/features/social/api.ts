/**
 * Friends, profiles, blocks and reports over the v3 RPCs (`.agent/v3/backend-interface.md` §5,
 * `supabase/migrations/0006_social.sql`). Reads are focus-aware server queries; every write goes
 * through `useServerAction`, which invalidates the server queries that write moves after it lands.
 */
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';

import { callRpc } from '@/data/server/rpc';
import { invalidateAfterWrite } from '@/data/server/invalidate';
import { SERVER_SLOW_STALE_MS, useServerQuery } from '@/data/server/useServerQuery';
import type { AxisKey, StatSums } from '@scoring';

import { friendlyError, isNotFound } from './errors';
import { USERNAME_RE } from './links';

/**
 * `private.public_card`: what a driver shows. The Safety Rating is there only for themselves and
 * for friends they share it with (null and unranked for anyone else).
 */
export interface PublicCard {
  user_id: string;
  username: string;
  safety_rating: number | null;
  ranked: boolean;
}

export type Relationship = 'self' | 'friend' | 'incoming' | 'outgoing' | 'none';

export interface PublicProfile extends PublicCard {
  /** Empty unless it is you, or a friend who shares their achievements. */
  achievements: string[];
  relationship: Relationship;
  /** You, or a friend who shares their driving stats. */
  can_view_stats: boolean;
  /** You, or a friend whose heat map is set to Friends. */
  can_view_heatmap: boolean;
  /**
   * The category scores, whole numbers (null each where unscored; a category an older server leaves
   * out reads as unscored); null unless it is you or a friend who shares them.
   */
  scores: Partial<Record<AxisKey, number | null>> | null;
}

export interface FriendsList {
  friends: PublicCard[];
  incoming: PublicCard[];
  outgoing: PublicCard[];
}

/** A search hit: a rating only ever for a friend who shares it. */
export interface SearchResult {
  user_id: string;
  username: string;
  safety_rating: number | null;
  ranked?: boolean;
}

export interface BlockedUser {
  user_id: string;
  username: string;
}

export type ReportReason = 'inappropriate_name' | 'harassment' | 'cheating' | 'impersonation' | 'other';
export const REPORT_REASONS: readonly ReportReason[] = [
  'inappropriate_name',
  'harassment',
  'cheating',
  'impersonation',
  'other',
];

export function useProfile(username: string): UseQueryResult<PublicProfile> {
  const name = username.toLowerCase();
  return useServerQuery<PublicProfile>(['profile', name], 'get_profile', { p_username: name }, {
    enabled: USERNAME_RE.test(name),
    staleMs: SERVER_SLOW_STALE_MS,
  });
}

export function useFriends(opts: { enabled?: boolean; staleMs?: number } = {}): UseQueryResult<FriendsList> {
  return useServerQuery<FriendsList>(['friends'], 'list_friends', undefined, opts);
}

/**
 * The caller's friend invite code (`my_friend_invite`, made on the first call and kept). It never
 * changes, so it is read once in a long while.
 */
export function useFriendInvite(opts: { enabled?: boolean } = {}): UseQueryResult<string> {
  return useServerQuery<string>(['friendInvite'], 'my_friend_invite', undefined, { staleMs: SERVER_SLOW_STALE_MS, ...opts });
}

/** `accept_friend_invite`: friends at once, or the caller's own link. A refusal throws. */
export interface InviteResult {
  status: 'friends' | 'self';
  username: string;
}

export function useBlocked(): UseQueryResult<BlockedUser[]> {
  return useServerQuery<BlockedUser[]>(['blocked'], 'list_blocked', undefined, { staleMs: SERVER_SLOW_STALE_MS });
}

/** Normalised search text, or null when it is too short or has characters no username has. */
export function searchQuery(text: string): string | null {
  const q = text.trim().toLowerCase();
  return q.length >= 3 && q.length <= 20 && /^[a-z0-9_]+$/.test(q) ? q : null;
}

export function useSearchUsers(query: string | null): UseQueryResult<SearchResult[]> {
  return useServerQuery<SearchResult[]>(['search', query], 'search_users', { p_query: query }, {
    enabled: query !== null,
  });
}

export function useMemberStats(userId: string | null, enabled: boolean): UseQueryResult<StatSums> {
  return useServerQuery<StatSums>(['memberStats', userId], 'get_member_stats', { p_user_id: userId }, {
    enabled: enabled && userId !== null,
    staleMs: SERVER_SLOW_STALE_MS,
  });
}

export function useHeatmap(userId: string | null, enabled: boolean): UseQueryResult<{ polyline: string }[]> {
  return useServerQuery<{ polyline: string }[]>(['heatmap', userId], 'get_heatmap', { p_user_id: userId }, {
    enabled: enabled && userId !== null,
    staleMs: SERVER_SLOW_STALE_MS,
  });
}

export interface ServerAction {
  /** Calls `fn`; resolves true on success (after the cache is invalidated), false on failure. */
  run: (fn: string, args?: Record<string, unknown>) => Promise<boolean>;
  /** The RPC in flight, so a screen can mark the one button that is busy. */
  pending: string | null;
  error: string | null;
  clearError: () => void;
}

/**
 * One write at a time: a second tap while one is in flight is ignored. A failure keeps the screen
 * as it was and sets `error` to friendly copy. A "not found" refusal (P0002: the request was
 * cancelled or answered, they are not friends anymore, the driver is gone) means the screen is out
 * of date, so it also re-reads what that write touches; the error line stays while it does.
 */
export function useServerAction(): ServerAction {
  const qc = useQueryClient();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const run = useCallback(
    async (fn: string, args?: Record<string, unknown>) => {
      if (busy.current) return false;
      busy.current = true;
      setPending(fn);
      setError(null);
      try {
        await callRpc<unknown>(fn, args);
        await invalidateAfterWrite(qc, fn);
        return true;
      } catch (e) {
        setError(friendlyError(e));
        // Not awaited: the button frees up now, and the re-read lands when it lands.
        if (isNotFound(e)) void invalidateAfterWrite(qc, fn).catch(() => undefined);
        return false;
      } finally {
        busy.current = false;
        setPending(null);
      }
    },
    [qc]
  );

  return { run, pending, error, clearError: useCallback(() => setError(null), []) };
}
