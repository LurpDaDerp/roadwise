import { Ionicons } from '@expo/vector-icons';
import { MIN_SCORED_MILES, MIN_SCORED_S } from '@scoring';
import { useMemo, useState } from 'react';
import { ScrollView, View } from 'react-native';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useUnits } from '@/data/queries/units';
import { PracticeDriveRow } from '@/features/permit/PracticeDriveRow';
import type { PracticeDriveView } from '@/features/permit/usePermit';
import { DrivePlacePrompt } from '@/features/places/DrivePlacePrompt';
import { formatDistance, type Units } from '@/lib/units';
import { Button, Card, Divider, IconButton, Text, useTheme } from '@/ui';
import { opaque, over } from '@/ui/sky/color';

import type { CommuteCompare } from './commuteCompare';
import { recapCopy } from './copy';
import { EventList } from './EventList';
import { formatDay, formatDuration, formatTimeSpan, routeLine, spokenDuration, spokenRoute } from './format';
import { meritWash } from './merit';
import { MeritBurst } from './MeritBurst';
import { MeritFacts } from './MeritFacts';
import { MeritGlow, useMeritReveal } from './useMeritReveal';
import { heroShineGround, SHINE_PARK } from './meritReveal';
import { MeritShine } from './MeritShine';
import type { LocalDrive, LocalDriveEvent } from './model';
import { NotDrivingSheet, ReportSheet } from './ReportSheet';
import { decodeRoute, leadIn } from './route';
import { RouteMap } from './RouteMap';
import { ShareSheet } from './ShareCard';
import { SpeedChart } from './SpeedChart';
import {
  canMarkNotDriving,
  eventRows,
  meritOf,
  notDrivingLabel,
  notDrivingRefusal,
  notDrivingRetryNote,
  reportWindowOpen,
  scoreState,
  type ReportReason,
  type ScoreState,
} from './summary';

export type SummaryViewProps = {
  drive: LocalDrive;
  events: readonly LocalDriveEvent[];
  /**
   * The recap's first open (opened from the drive's end or its notification, and never opened
   * before): the hero plays its merit reveal once. False: it shows still. Null while the screen is
   * still finding out (the hero waits unseen).
   */
  fresh: boolean | null;
  /** The screen is in front: leaving it mid-reveal skips to the still end. Default true. */
  active?: boolean;
  /** "Wasn't driving" uses left this month (from the server summary); null when unknown. */
  notDrivingLeft: number | null;
  now: number;
  onBack: () => void;
  onReport: (eventId: string, reason: Exclude<ReportReason, 'not_driving'>) => Promise<void>;
  onNotDriving: () => Promise<void>;
  /** How this commute drive compares with the usual one on its leg, when as good or better (`useCommuteCompare`); absent or null: no line. */
  commute?: CommuteCompare | null;
  /** The drive's place in the permit's practice log (`usePracticeDrive`); absent or null: not a practice drive, no row. */
  practice?: PracticeDriveView | null;
  /** Sets this drive's supervisor (the practice row's Change). */
  onPracticeSupervisor?: (name: string) => Promise<boolean>;
};

const COMMUTE_ICON: Record<CommuteCompare['kind'], keyof typeof Ionicons.glyphMap> = {
  fewer: 'sparkles-outline',
  clean: 'checkmark-circle-outline',
  same: 'reorder-two-outline',
};

function StateBlock({ title, body, testID }: { title: string; body: string; testID: string }) {
  return (
    <View testID={testID} style={{ gap: 4, flexShrink: 1 }}>
      <Text variant="title1">{title}</Text>
      <Text variant="callout" tone="muted">
        {body}
      </Text>
    </View>
  );
}

/** What the score card says when the drive has no score. */
function StateHead({ state, drive, units }: { state: Exclude<ScoreState, { kind: 'score' }>; drive: LocalDrive; units: Units }) {
  const s = recapCopy.states;
  switch (state.kind) {
    case 'too_short':
      return <StateBlock testID="state-too-short" title={s.tooShort.title} body={s.tooShort.body(formatDistance(MIN_SCORED_MILES, units), MIN_SCORED_S / 60)} />;
    case 'not_scored':
      return <StateBlock testID="state-not-scored" title={s.notScored.title} body={recapCopy.notScoredWhy[drive.reason ?? drive.result?.reason ?? ''] ?? s.notScored.body} />;
    case 'not_driving':
      return <StateBlock testID="state-not-driving" title={s.notDriving.title} body={s.notDriving.body} />;
    case 'recording':
      return <StateBlock testID="state-recording" title={s.recording.title} body={s.recording.body} />;
  }
}

/**
 * The drive recap, top to bottom: time and distance, the route map, then the score card: the hero, the share card's smaller sibling (the tier's icon,
 * score, distance and time in the tier's colour on a soft wash of it, with the tier's shine from
 * tier 3 and its glow around the card) with Share right beside it,
 * a commute drive's line against the usual one on its leg (only when as good or better), a
 * practice drive's row (Permit mode: how long, the minutes at night, who supervised), and the
 * drive's events under it; then the speed chart in its own card (only where the events are listed:
 * never on a drive in progress or marked "Wasn't driving"). "Wasn't driving" sits in a fixed footer.
 */
export function SummaryView({
  drive,
  events,
  fresh,
  active = true,
  notDrivingLeft,
  now,
  onBack,
  onReport,
  onNotDriving,
  commute = null,
  practice = null,
  onPracticeSupervisor,
}: SummaryViewProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const units = useUnits();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reporting, setReporting] = useState<string | null>(null);
  const [confirmNotDriving, setConfirmNotDriving] = useState(false);
  // "I wasn't driving" in a report: the confirm opens once the report sheet has gone (iOS shows
  // one modal at a time and refuses a second while the first is still leaving).
  const [notDrivingNext, setNotDrivingNext] = useState(false);
  const [sharing, setSharing] = useState(false);

  const state = useMemo(() => scoreState(drive, events), [drive, events]);
  const tier = useMemo(() => meritOf(drive, events), [drive, events]);
  const rows = useMemo(() => eventRows(events, units), [events, units]);
  const runs = useMemo(() => decodeRoute(drive.polyline), [drive.polyline]);
  // From where the drive began (the parked spot of a start found in the motion history) to its first fix.
  const lead = useMemo(() => leadIn(drive.start, runs), [drive.start, runs]);
  const score = state.kind === 'score' ? state.value : null;
  const selected = events.find((e) => e.id === selectedId) ?? null;
  // Reports close 7 days after the drive ended, the server's line; a sheet left open past it closes too.
  const reportOk = reportWindowOpen(drive, now);
  const reportEvent = reportOk ? (events.find((e) => e.id === reporting) ?? null) : null;
  const notDrivingOk = canMarkNotDriving(drive, now) && notDrivingLeft !== 0;
  const refusal = notDrivingRefusal(drive);
  const retryNote = notDrivingRetryNote(drive);
  // The events list for a drive that is kept; a drive in progress or marked has none to work on.
  const listed = state.kind === 'score' || state.kind === 'too_short' || state.kind === 'not_scored';
  const wash = tier !== null && score !== null ? meritWash(tier, t.scheme) : null;
  const surface = opaque(t.colors.surface);
  const ground = t.scheme === 'dark' ? 'dark' : 'light';
  const washed = wash ? over(surface, wash) : null;
  const shined = tier !== null && washed ? heroShineGround(tier, ground, washed) : null;
  const shownTier = score !== null ? tier : null;
  const { attachShine, ...reveal } = useMeritReveal({ tier: shownTier, play: fresh, active });
  const box = reveal.box;
  // From → to, as the drive rows show it; a drive with no labels (restored, or from before) shows none.
  const labelled = drive.fromLabel !== null || drive.toLabel !== null;
  const share = (
    <Button label={recapCopy.share} icon="share-outline" size="sm" variant="secondary" onPress={() => setSharing(true)} testID="share" />
  );

  return (
    <View style={{ flex: 1 }}>
      <ScrollView contentContainerStyle={{ padding: t.space.lg, gap: t.space.lg }} testID="drive-summary">
        {/* 1. Time and distance */}
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.space.md }}>
          <IconButton icon="chevron-back" accessibilityLabel="Back" onPress={onBack} testID="back" variant="surface" />
          <View
            style={{ flex: 1 }}
            testID="summary-trip"
            accessible
            accessibilityRole="header"
            accessibilityLabel={`${spokenDuration(drive.durationS)}, ${formatDistance(drive.miles, units, { spoken: true })}. ${labelled ? `${spokenRoute(drive)}. ` : ''}${formatDay(drive.startedAt)}, ${formatTimeSpan(drive.startedAt, drive.endedAt)}`}
          >
            <Text variant="title2">
              {formatDuration(drive.durationS)} · {formatDistance(drive.miles, units)}
            </Text>
            {labelled ? (
              <Text variant="subhead" testID="summary-route">
                {routeLine(drive)}
              </Text>
            ) : null}
            <Text variant="subhead" tone="muted">
              {formatDay(drive.startedAt)} · {formatTimeSpan(drive.startedAt, drive.endedAt)}
            </Text>
          </View>
        </View>

        {/* 2. Route map */}
        <RouteMap runs={runs} lead={lead} ends={drive} events={rows.map((r) => r.event)} highlighted={selected} />
        {/* "Save as Home?" when this drive's end or start is surely Home, Work or School (nothing otherwise) */}
        <DrivePlacePrompt clientTripId={drive.clientTripId} />

        {/* 3. The score card: the hero (or the drive's state) with Share beside it, then the events;
            the tier's glow behind the card and the landing's burst over it */}
        <View>
          {shownTier !== null && state.kind === 'score' ? <MeritGlow tier={shownTier} radius={t.radius.card} style={reveal.glowStyle} /> : null}
          <Card testID="summary-score-card">
            {state.kind === 'score' ? (
              <View style={{ gap: t.space.xs }}>
                <Animated.View
                  testID="summary-hero"
                  onLayout={reveal.onLayout}
                  style={[
                    {
                      flexDirection: 'row',
                      alignItems: 'flex-start',
                      gap: t.space.md,
                      padding: wash ? t.space.md : 0,
                      margin: wash ? -t.space.sm : 0,
                      borderRadius: t.radius.lg,
                      borderCurve: 'continuous',
                      overflow: 'hidden',
                      backgroundColor: wash ?? 'transparent',
                    },
                    reveal.heroStyle,
                  ]}
                >
                  {shownTier !== null && box ? (
                    <MeritShine
                      ref={attachShine}
                      tier={shownTier}
                      ground={ground}
                      width={box.width}
                      height={box.height}
                      park={SHINE_PARK.hero}
                      hidden={reveal.shineHidden}
                      testID="summary-shine"
                    />
                  ) : null}
                  {/* A tap on the facts skips a reveal in play, or replays a pass of the shine on a resting tier 4 or 5; never Share's touch */}
                  <View
                    style={{ flex: 1, minWidth: 0 }}
                    onStartShouldSetResponder={() => reveal.tappable}
                    onResponderRelease={reveal.tap}
                    testID="summary-hero-tap"
                  >
                    <MeritFacts
                      key={reveal.factsKey}
                      size="hero"
                      score={score}
                      miles={drive.miles}
                      durationS={drive.durationS}
                      units={units}
                      tier={tier}
                      surfaces={washed ? [surface, washed, ...(shined ? [shined] : [])] : [surface]}
                      plainInk={t.colors.text}
                      countUp={reveal.countUp}
                      countMs={reveal.countMs}
                      pulse={reveal.pulse}
                      testID="summary-facts"
                    />
                  </View>
                  {share}
                </Animated.View>
                {commute !== null ? (
                  <View
                    accessible
                    accessibilityLabel={commute.spoken}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.sm, paddingTop: t.space.sm }}
                    testID="summary-commute"
                  >
                    <Ionicons name={COMMUTE_ICON[commute.kind]} size={t.size.iconSm} color={t.colors.textMuted} />
                    <Text variant="subhead" tone="muted" style={{ flex: 1 }}>
                      {commute.text}
                    </Text>
                  </View>
                ) : null}
                {state.sync !== null ? (
                  <Text variant="footnote" tone="muted" testID={state.sync === 'refused' ? 'state-sync-refused' : 'state-not-synced'} style={{ paddingTop: t.space.sm }}>
                    {state.sync === 'refused' ? recapCopy.syncRefused : recapCopy.notSynced}
                  </Text>
                ) : null}
              </View>
            ) : (
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: t.space.md }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                  <StateHead state={state} drive={drive} units={units} />
                </View>
                {share}
              </View>
            )}
            {practice !== null && onPracticeSupervisor ? <PracticeDriveRow practice={practice} onSupervisor={onPracticeSupervisor} /> : null}
            {listed ? (
              <>
                <Divider />
                <EventList
                  rows={rows}
                  allowNotDriving={notDrivingOk}
                  allowReport={reportOk}
                  selectedId={selectedId}
                  onSelect={(id) => setSelectedId((cur) => (cur === id ? null : id))}
                  onReport={setReporting}
                />
              </>
            ) : null}
          </Card>
          {reveal.burst !== null && shownTier !== null && box ? (
            <MeritBurst
              key={reveal.burst}
              tier={shownTier}
              light={ground === 'light'}
              origin={{ x: t.space.lg + box.x + t.space.md + 36, y: t.space.lg + box.y + t.space.md + 20 }}
              onDone={reveal.endBurst}
            />
          ) : null}
        </View>

        {/* 4. Speed over time against the limit (never on the share card); like the events, none on a drive in progress or marked */}
        {listed ? <SpeedChart drive={drive} events={events} units={units} /> : null}
      </ScrollView>

      {/* "Wasn't driving", when it is on offer or the server said why not. The screen adds the
          bottom inset under it; the bar tops that up to 12 pt, so on a phone with none (a
          Home-button iPhone) its button and note don't sit on the screen's edge. */}
      {notDrivingOk || refusal ? (
        <View
          testID="not-driving-bar"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: t.space.md,
            paddingHorizontal: t.space.lg,
            paddingTop: t.space.md,
            paddingBottom: Math.max(0, t.space.md - insets.bottom),
            borderTopWidth: 1,
            borderTopColor: t.colors.divider,
            backgroundColor: t.colors.bg,
          }}
        >
          {notDrivingOk ? (
            <View style={{ flex: 1, gap: t.space.xs }}>
              <Button
                label={notDrivingLabel(notDrivingLeft)}
                variant="ghost"
                size="sm"
                onPress={() => setConfirmNotDriving(true)}
                testID="not-driving"
                style={{ alignSelf: 'flex-start' }}
              />
              {retryNote ? (
                <Text variant="footnote" tone="muted" testID="not-driving-retry">
                  {retryNote}
                </Text>
              ) : null}
            </View>
          ) : (
            <Text variant="footnote" tone="muted" testID="not-driving-refused" style={{ flex: 1 }}>
              {refusal}
            </Text>
          )}
        </View>
      ) : null}

      <ReportSheet
        event={reportEvent}
        allowNotDriving={notDrivingOk}
        onClose={() => setReporting(null)}
        onSend={onReport}
        onNotDriving={() => {
          setNotDrivingNext(true);
          setReporting(null);
        }}
        onDismiss={() => {
          if (!notDrivingNext) return;
          setNotDrivingNext(false);
          setConfirmNotDriving(true);
        }}
      />
      <NotDrivingSheet visible={confirmNotDriving} left={notDrivingLeft} onClose={() => setConfirmNotDriving(false)} onConfirm={onNotDriving} />
      <ShareSheet visible={sharing} onClose={() => setSharing(false)} data={{ runs, lead, miles: drive.miles, durationS: drive.durationS, score, tier: score === null ? null : tier, units }} />
    </View>
  );
}
