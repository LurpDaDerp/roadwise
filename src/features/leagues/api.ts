/**
 * The Friends tab's board, read from the server (`public.get_friends_board()`): you and every
 * friend. It refreshes on focus and on pull.
 */
import type { AxisKey } from '@scoring';
import type { UseQueryResult } from '@tanstack/react-query';

import { useServerQuery } from '@/data/server/useServerQuery';

export interface FriendsBoardRow {
  rank: number;
  user_id: string;
  username: string;
  /** The Safety Rating; null with no miles in the 90 days. */
  value: number | null;
  ranked: boolean;
  is_me: boolean;
  /** Miles in the last 90 days (scored drives). Null only from an older server. */
  miles_90d: number | null;
  /** Miles of every kept drive ever ("Wasn't driving" left out). Absent from an older server. */
  miles_total?: number | null;
  /** The category scores of the last 90 days, whole numbers, null each where unscored. Absent from an older server. */
  scores?: Partial<Record<AxisKey, number | null>> | null;
}

export function useFriendsBoard(): UseQueryResult<FriendsBoardRow[]> {
  return useServerQuery<FriendsBoardRow[]>(['friends-board'], 'get_friends_board', undefined);
}
