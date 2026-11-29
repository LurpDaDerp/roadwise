/**
 * The drive screens wired to their data: local drives from `@/data/queries` (plan §10), their
 * scores, the server summary for "Wasn't driving" uses left, and the drive actions. A recap shown
 * is marked seen (`recapSeen.ts`): its notification's "I wasn't driving" then only opens it, and
 * the hero's merit reveal plays only on the open that found it unseen.
 */
import { useQueryClient } from '@tanstack/react-query';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { useDataSource, useDb, useDriveDetail, useDriveHistory } from '@/data/queries';
import { useArchivedKinds } from '@/data/queries/archived';
import { carFilterUid } from '@/data/queries/keys';
import { useMySummary } from '@/data/server/summary';
import { markNotDriving, reportEvent } from '@/data/sync/driveActions';
import { autoDrivesOn, useAutoDrives } from '@/features/autoDrives/useAutoDrives';
import { usePairedCarLabels } from '@/features/carLink/usePairedCars';
import { usePullRefresh } from '@/features/leagues/components';
import { usePracticeDrive } from '@/features/permit/usePermit';
import { EmptyState, Screen, Skeleton, useTheme } from '@/ui';

import { BackHeader } from './BackHeader';
import { HistoryView } from './HistoryView';
import { markRecapSeen, wasRecapSeen } from './recapSeen';
import type { HistoryFilter } from './model';
import { driveSummaryHref, HOME_HREF } from './routes';
import { SummaryView, type SummaryViewProps } from './SummaryView';
import { useCommuteCompare } from './useCommuteCompare';
import { useDriveScores } from './useDriveScores';

function useBack() {
  const router = useRouter();
  return () => (router.canGoBack() ? router.back() : router.replace(HOME_HREF));
}

export function DriveHistoryScreen() {
  const router = useRouter();
  const back = useBack();
  const { now } = useDataSource();
  const [picked, setFilter] = useState<HistoryFilter>('all');
  const cars = usePairedCarLabels();
  // A car filter lasts while its chip shows: a car forgotten (or fewer than 2 paired) goes back to
  // all, for good (pairing it again leaves the filter off).
  const pickedCar = carFilterUid(picked);
  const filter: HistoryFilter = pickedCar !== null && !cars.some((c) => c.uid === pickedCar) ? 'all' : picked;
  if (filter !== picked) setFilter(filter);
  const q = useDriveHistory(filter);
  // The spinner shows for the driver's own pull only, not for a background refetch (a sync, a report).
  const pull = usePullRefresh(q.refetch);
  const scores = useDriveScores(q.data);
  const archived = useArchivedKinds();
  const auto = useAutoDrives();
  return (
    <Screen padded={false}>
      <HistoryView
        drives={q.data}
        loading={q.isLoading}
        error={q.isError}
        filter={filter}
        onFilter={setFilter}
        onOpen={(id) => router.push(driveSummaryHref(id))}
        onBack={back}
        onHome={() => router.dismissTo(HOME_HREF)}
        onRefresh={pull.onRefresh}
        refreshing={pull.refreshing}
        now={Math.floor(now() / 3_600_000) * 3_600_000}
        scores={scores}
        autoDrives={autoDrivesOn(auto)}
        {...(archived.data ? { archived: archived.data } : {})}
        cars={cars}
      />
    </Screen>
  );
}

/** The recap with its commute line and its practice row (Permit mode), read once the drive is there. */
function DriveRecap(props: Omit<SummaryViewProps, 'commute' | 'practice' | 'onPracticeSupervisor'>) {
  const commute = useCommuteCompare(props.drive);
  const { practice, setSupervisor } = usePracticeDrive(props.drive);
  return <SummaryView {...props} commute={commute} practice={practice} onPracticeSupervisor={setSupervisor} />;
}

export function DriveSummaryScreen() {
  const t = useTheme();
  const back = useBack();
  const qc = useQueryClient();
  const db = useDb();
  const { clientTripId, fresh } = useLocalSearchParams<{ clientTripId: string; fresh?: string }>();
  const detail = useDriveDetail(clientTripId ?? '');
  const summary = useMySummary();
  const { now } = useDataSource();
  // The reveal plays only when opened from the drive's end or its notification AND never opened
  // before: whether it was seen is read before this open marks it (once per drive, so an effect run
  // twice still reads the answer from before the mark). Null until known.
  const [isFresh] = useState(fresh === '1');
  const shown = detail.data ? detail.data.drive.clientTripId : null;
  const [firstOpen, setFirstOpen] = useState<boolean | null>(isFresh ? null : false);
  const seenRead = useRef<{ id: string; first: Promise<boolean> } | null>(null);
  useEffect(() => {
    if (shown === null) return;
    let live = true;
    if (seenRead.current?.id !== shown) {
      const first = isFresh ? wasRecapSeen(db, shown).then((seen) => !seen, () => false) : Promise.resolve(false);
      seenRead.current = { id: shown, first };
      void first.then(() => markRecapSeen(db, shown)).catch(() => {});
    }
    void seenRead.current.first.then((f) => {
      if (live) setFirstOpen(f);
    });
    return () => {
      live = false;
    };
  }, [db, shown, isFresh]);
  // In front: leaving mid-reveal skips it to its still end.
  const [focused, setFocused] = useState(true);
  useFocusEffect(
    useCallback(() => {
      setFocused(true);
      return () => setFocused(false);
    }, [])
  );

  if (!detail.data) {
    return (
      <Screen>
        <BackHeader title="Drive" onBack={back} />
        {detail.isLoading ? (
          <View style={{ gap: t.space.lg }} testID="summary-loading">
            <Skeleton width="100%" height={160} radius={t.radius.card} />
            <Skeleton width="100%" height={240} radius={t.radius.card} />
          </View>
        ) : (
          <EmptyState
            title={detail.isError ? "Couldn't open this drive" : 'Drive not found'}
            body={detail.isError ? 'Something went wrong. Try again in a moment.' : "This drive isn't on this phone."}
            icon="car-outline"
            action={{ label: 'Back', onPress: back }}
          />
        )}
      </Screen>
    );
  }

  const { drive, events } = detail.data;
  return (
    <Screen padded={false}>
      <DriveRecap
        drive={drive}
        events={events}
        fresh={firstOpen}
        active={focused}
        notDrivingLeft={summary.data?.not_driving_left ?? null}
        now={now()}
        onBack={back}
        onReport={async (eventId, reason) => {
          const outcome = await reportEvent(drive.clientTripId, eventId, reason, { db, queryClient: qc });
          if (outcome === 'missing') throw new Error('event not found');
        }}
        onNotDriving={async () => {
          const outcome = await markNotDriving(drive.clientTripId, { db, queryClient: qc });
          if (outcome === 'missing') throw new Error('drive not found');
        }}
      />
    </Screen>
  );
}
