import { nativeShareImage } from '@drive-sense';
import type { MeritTier } from '@scoring';
import * as Sharing from 'expo-sharing';
import { LinearGradient } from 'expo-linear-gradient';
import { forwardRef, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PixelRatio, Platform, Text as RNText, StyleSheet, useWindowDimensions, View, type TextStyle } from 'react-native';
import { captureRef } from 'react-native-view-shot';

import { CARD_GIF, cardGif, gifTier } from '@/lib/gif';
import { readShareFile, removeShareImage, writeShareGif } from '@/lib/shareImages';
import type { Units } from '@/lib/units';
import { mix } from '@/ui/sky/color';
import { Banner, Button, SceneScope, Sheet, ToggleRow, tokens, useTheme, withAlpha } from '@/ui';

import { MeritFacts } from './MeritFacts';
import { meritCardStops } from './merit';
import { CARD_SIZE, cardSurfaces } from './meritReveal';
import { MeritShine, type ShineMode } from './MeritShine';
import type { Lead, Runs } from './route';
import { RouteSketch } from './RouteSketch';
import { bandAlpha, mapCredit, mapOffered, ShareMapBackdrop, type Band, type Box, type MapStatus } from './ShareMap';

export type ShareCardData = {
  /** The route's runs, each drawn apart (`decodeRoute`): the whole route on a drive this phone recorded. */
  runs: Runs;
  /** The dashed lead-in from where the drive began to the route (`leadIn`); absent or null for none. */
  lead?: Lead | null;
  miles: number;
  durationS: number;
  /** The drive score out of 100 (the recap's); null when the drive has none, and the card says "—". */
  score: number | null;
  /** `driveMerit(score, miles)`; null with no score. */
  tier: MeritTier | null;
  /** The driver's distance units. */
  units: Units;
};

/** Gold, the reward colour, carries the route on the card. */
const GOLD = tokens.color.dark.gold;
/** The ink on a merit-coloured card. */
const WHITE = '#FFFFFF';
const W = CARD_SIZE.width;
const H = CARD_SIZE.height;
/**
 * With the map on: where the route sits. The wordmark ends near y = 44 and the facts' text starts
 * near y = 252, and the sky fades the map out in between (`MAP_BAND`), so the box keeps to the
 * clearly visible middle: about 40 pt of eased fade above the route and 50 pt below it, where the
 * sky covers it less than half.
 */
export const MAP_BOX: Box = { left: 24, top: 82, right: W - 24, bottom: 202 };
/**
 * With the map on: how the sky covers the map (card points from the top). Opaque to y = 40 behind
 * the wordmark and eased out to nothing by 104; nothing before 150, eased in to opaque by 256, just
 * behind the facts (their text starts near 252, over 99 % sky), and solid to the bottom.
 */
export const MAP_BAND: Band = { topSolid: 40, topEnd: 104, bottomStart: 150, bottomSolid: 256 };
/** With the map on, the shine fades over the map just as the card's background does. */
const mapFade = (y: number) => bandAlpha(y, MAP_BAND);

/** Text on the captured card: a fixed-size image, so its type never follows Dynamic Type (the shared PNG would clip). */
function CardText({ children, style, testID }: { children: React.ReactNode; style?: TextStyle; testID?: string }) {
  const t = useTheme();
  const s = t.type.title3;
  return (
    <RNText
      allowFontScaling={false}
      maxFontSizeMultiplier={1}
      style={[{ fontFamily: s.fontFamily, fontSize: s.fontSize, lineHeight: s.lineHeight, color: t.colors.text }, style]}
      testID={testID}
    >
      {children}
    </RNText>
  );
}

/**
 * The Strava-style image: the "RoadWise" wordmark in white, a dark gradient of the drive's merit
 * colour (`meritCardStops`: the merit tag's hue, deepened, muted at the low tiers and richer up to
 * a metallic gold; a drive with no tier keeps the hour's sky, the same scene as the app's hero
 * cards), from tier 3 the tier's shine (`MeritShine`: a ridge on tiers 4 and 5, then one wide soft
 * band of light, resting in the diagonal between the wordmark and the facts, or gliding across the
 * card without end on tiers 4 and 5; with the map on it fades over the map as the background does), the
 * route in gold (with its dashed lead-in from where the drive began, when it has one) or, with
 * "Show map" on, the map of its area, then the drive's three facts as the recap's hero shows them
 * (`MeritFacts`): the tier's icon beside the score, then distance and time, in the tier's colour,
 * repaired against the shine's soft edge too (`cardSurfaces`). Nothing else: no date, place, event
 * count, rating, badge or tier name, and never a speed.
 */
export const ShareCard = forwardRef<
  View,
  {
    data: ShareCardData;
    /**
     * Show the map of the route's area behind the card (`ShareMapBackdrop`): a new `attempt` loads
     * it afresh, and `onStatus` hears when it is in the card or has failed.
     */
    map?: { attempt: number; onStatus: (s: MapStatus) => void } | null;
    /**
     * The shine (`ShineMode`): `still` (default, resting where it parks), `loop` (gliding without
     * end on tiers 4 and 5; the share sheet's preview), or `none` (only the ground and ridge, for a
     * frame export that draws the light itself, with `meritReveal.ts`'s geometry).
     */
    shine?: ShineMode;
  }
>(function ShareCard({ data, map, shine = 'still' }, ref) {
  const t = useTheme();
  const scene = t.sky.scene;
  const tiered = data.tier !== null;
  const stops = data.tier === null ? scene : meritCardStops(data.tier);
  // The map's backdrop wants three stops (its middle one washes the map): a merit gradient's midpoint.
  const mapScene: readonly [string, string, string] = data.tier === null ? scene : [stops[0]!, mix(stops[0]!, stops[1]!, 0.5), stops[1]!];
  return (
    <SceneScope>
      <View ref={ref} collapsable={false} testID="share-card" style={{ width: W, height: H, borderRadius: 28, overflow: 'hidden', padding: 20 }}>
        <LinearGradient colors={stops} start={{ x: 0.1, y: 0 }} end={{ x: 0.9, y: 1 }} style={StyleSheet.absoluteFill} testID="share-card-bg" />
        {map ? (
          <ShareMapBackdrop
            key={map.attempt}
            runs={data.runs}
            lead={data.lead ?? null}
            width={W}
            height={H}
            box={MAP_BOX}
            scene={mapScene}
            stroke={GOLD}
            strokeWidth={5}
            band={MAP_BAND}
            onStatus={map.onStatus}
          />
        ) : null}
        {data.tier !== null ? <MeritShine tier={data.tier} ground="card" width={W} height={H} park="card" mode={shine} ridge fade={map ? mapFade : undefined} testID="share-shine" /> : null}
        <CardText style={{ fontStyle: 'italic', ...(tiered ? { color: WHITE } : null) }} testID="share-wordmark">
          RoadWise
        </CardText>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          {map ? null : <RouteSketch runs={data.runs} lead={data.lead ?? null} size={180} stroke={GOLD} strokeWidth={5} background="transparent" />}
        </View>
        <MeritFacts
          size="card"
          score={data.score}
          miles={data.miles}
          durationS={data.durationS}
          units={data.units}
          tier={data.tier}
          surfaces={data.tier === null ? stops : cardSurfaces(data.tier)}
          plainInk={tiered ? WHITE : t.onScene.text}
          testID="share-facts"
        />
        {map ? (
          <CardText style={{ position: 'absolute', right: 20, bottom: 4, fontSize: 9, lineHeight: 12, fontStyle: 'normal', color: tiered ? withAlpha(WHITE, 0.7) : t.onScene.textMuted }}>{mapCredit()}</CardText>
        ) : null}
      </View>
    </SceneScope>
  );
});

/** The share sheet's title over the image. */
const SHEET_TITLE = 'Share your drive';

/**
 * Hands the captured card to the system share sheet. iPhone: expo-sharing's sheet (Save Image is
 * the system's own there). Android: drive-sense's chooser (`nativeShareImage`), which adds Save
 * image on Android 10+; expo-sharing's in a build without it. False when the sheet never opened.
 */
async function shareCardImage(uri: string): Promise<boolean> {
  const native = Platform.OS === 'android' ? nativeShareImage() : null;
  if (native) return native(uri, { title: SHEET_TITLE });
  await Sharing.shareAsync(uri, { mimeType: 'image/png', dialogTitle: SHEET_TITLE, UTI: 'public.png' });
  return true;
}

/**
 * Hands the card's GIF to the system share sheet. iPhone: expo-sharing's sheet, as the PNG. Android:
 * drive-sense's chooser (Save image there) in a build whose chooser takes a GIF (its
 * `shareImageTypes`); expo-sharing's sheet in an older build, or when the chooser could not open.
 * Rejects when no sheet opened.
 */
async function shareCardGif(uri: string): Promise<void> {
  const native = Platform.OS === 'android' ? nativeShareImage('gif') : null;
  if (native) {
    try {
      if (await native(uri, { title: SHEET_TITLE })) return;
    } catch {
      // expo-sharing's sheet instead.
    }
  }
  await Sharing.shareAsync(uri, { mimeType: 'image/gif', UTI: 'com.compuserve.gif', dialogTitle: SHEET_TITLE });
}

/**
 * The size to capture the card at for the GIF (`CARD_GIF`, px): view-shot takes points on iPhone
 * (drawn at the screen's scale) and pixels on Android.
 */
export function gifCaptureSize(os: string = Platform.OS, ratio: number = PixelRatio.get()): { width: number; height: number } {
  const per = os === 'ios' ? ratio : 1;
  return { width: CARD_GIF.width / per, height: CARD_GIF.height / per };
}

/** Two frames from now: React has drawn the last change and the native views have it. */
const twoFrames = () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

/**
 * The preview's scale in the share sheet: 1 on every window 352 pt wide and up, where the 320 pt card
 * fits the sheet (overhanging its 24 pt padding by at most 16 pt); on a narrower one (a foldable's
 * cover screen, a small Android phone at a large display size) it shrinks to keep 8 pt clear of the
 * panel's edges. Only the preview shrinks: the shared image is drawn at the card's own size.
 */
export function shareCardScale(windowWidth: number): number {
  if (!Number.isFinite(windowWidth) || windowWidth <= 0) return 1;
  return Math.min(1, Math.max(0.5, (windowWidth - 32) / W));
}

/**
 * The preview's box: the card at its own size (fit 1: a plain box), or scaled down by `fit` into a
 * box of the scaled size.
 */
function FitPreview({ fit, children }: { fit: number; children: React.ReactNode }) {
  if (fit >= 1) return <View>{children}</View>;
  return (
    <View style={{ width: W * fit, height: H * fit }} testID="share-preview-fit">
      <View style={{ width: W, height: H, marginLeft: (W * fit - W) / 2, marginTop: (H * fit - H) / 2, transform: [{ scale: fit }] }}>{children}</View>
    </View>
  );
}

/**
 * Preview the card, then hand the image to the system share sheet. "Show map" puts the map of the
 * route's area behind the card (Apple's on iPhone, Google's on Android with a maps key); it is off
 * each time the sheet opens. With it on, Share waits for the map, and says so if the map can't load
 * rather than share a card without it.
 */
export function ShareSheet({ visible, data, onClose }: { visible: boolean; data: ShareCardData; onClose: () => void }) {
  const t = useTheme();
  const fit = shareCardScale(useWindowDimensions().width);
  const card = useRef<View>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'error' | 'mapError'>('idle');
  const offered = useMemo(() => mapOffered(data.runs, W, H, MAP_BOX), [data.runs]);
  const [withMap, setWithMap] = useState(false);
  const [mapStatus, setMapStatus] = useState<MapStatus>('loading');
  const [attempt, setAttempt] = useState(0);
  const status = useRef<MapStatus>('loading');
  const waiters = useRef<((ready: boolean) => void)[]>([]);
  /** Bumped when the sheet opens or closes and when Show map goes off: a share begun before stops quietly. */
  const shareGen = useRef(0);
  /**
   * The GIF's still: a second card with its light left out (the GIF draws it itself),
   * drawn under the preview only while it is captured, so the preview never changes.
   */
  const still = useRef<View>(null);
  /** The share whose still is drawn (each share's own number); 0 for none. */
  const [stillFor, setStillFor] = useState(0);
  const stillCount = useRef(0);
  const stillDrawn = useRef<(() => void) | null>(null);
  /** The preview holds its shine still where it parks, for a PNG capture. */
  const [holdShine, setHoldShine] = useState(false);

  // Off every time the sheet opens.
  const [open, setOpen] = useState(visible);
  if (open !== visible) {
    setOpen(visible);
    if (visible) {
      setWithMap(false);
      setState('idle');
    }
  }

  useEffect(() => {
    if (stillFor === 0) return;
    const drawn = stillDrawn.current;
    stillDrawn.current = null;
    drawn?.();
  }, [stillFor]);

  /** A share waiting for the map is let go (its map is gone): it never resumes on a later map. */
  const dropWaiters = useCallback(() => {
    shareGen.current += 1;
    const ws = waiters.current;
    waiters.current = [];
    for (const w of ws) w(false);
  }, []);
  useEffect(dropWaiters, [visible, dropWaiters]);

  const onMapStatus = useCallback((s: MapStatus) => {
    status.current = s;
    setMapStatus(s);
    if (s === 'loading') return;
    const ws = waiters.current;
    waiters.current = [];
    for (const w of ws) w(s === 'ready');
  }, []);

  const loadMap = () => {
    onMapStatus('loading');
    setAttempt((a) => a + 1);
  };

  /** True once the map is in the card; false when it failed. A failed map is tried again first. */
  const mapReady = (): Promise<boolean> => {
    if (status.current === 'ready') return Promise.resolve(true);
    if (status.current === 'failed') loadMap();
    return new Promise((resolve) => waiters.current.push(resolve));
  };

  /** Draws the GIF's still card under the preview and waits until the native views have it. */
  const showStill = async (): Promise<void> => {
    await new Promise<void>((resolve) => {
      stillDrawn.current = resolve;
      stillCount.current += 1;
      setStillFor(stillCount.current);
    });
    await twoFrames();
  };

  /**
   * Tiers 4 and 5 with Show map off: the card as a looping GIF of its shine (`cardGif`), handed to
   * the share sheet (`shareCardGif`). It is made from a capture of the still card, deleted once
   * read; the preview keeps its own shine throughout. True once a sheet opened; false to share the
   * PNG instead: any failure, the size cap, or past the time budget (both `CARD_GIF`). The GIF goes
   * as the PNG does: on iPhone when the sheet closes; on Android it waits for the sweep of share
   * images about 10 minutes old (its name is a capture's), as the target may still be reading it.
   */
  const shareGif = async (tier: 4 | 5, stale: () => boolean): Promise<boolean> => {
    const deadline = Date.now() + CARD_GIF.budgetMs;
    let gif: string;
    try {
      let png: string;
      try {
        await showStill();
        if (stale()) return false;
        png = await captureRef(still, { format: 'png', quality: 1, result: 'tmpfile', ...gifCaptureSize() });
      } finally {
        setStillFor(0);
      }
      let bytes: Uint8Array;
      try {
        bytes = await readShareFile(png);
      } finally {
        removeShareImage(png);
      }
      if (stale()) return false;
      const out = await cardGif(bytes, tier, { deadline, cancelled: stale });
      if (out.length > CARD_GIF.maxBytes || stale()) return false;
      gif = writeShareGif(out);
    } catch {
      return false;
    }
    let opened = false;
    try {
      await shareCardGif(gif);
      opened = true;
    } catch {
      // No sheet: the PNG goes instead.
    } finally {
      if (Platform.OS === 'ios' || !opened) removeShareImage(gif);
    }
    return opened;
  };

  /**
   * Before a PNG capture of a tier 4 or 5 card: the preview's shine stops where it parks until the
   * capture is done, so the image holds the resting shine, never a moment of the loop.
   */
  const shineAtRest = async (): Promise<void> => {
    if (!gifTier(data.tier) || t.reduceMotion) return;
    setHoldShine(true);
    await twoFrames();
  };

  const share = async () => {
    const gen = shareGen.current;
    const stale = () => gen !== shareGen.current;
    setState('busy');
    try {
      if (withMap && offered) {
        const ready = await mapReady();
        if (stale()) return;
        if (!ready) {
          setState('mapError');
          return;
        }
      }
      const available = await Sharing.isAvailableAsync();
      if (stale()) return;
      if (!available) throw new Error('sharing unavailable');
      if (gifTier(data.tier) && !(withMap && offered)) {
        const shared = await shareGif(data.tier, stale);
        if (stale()) return;
        if (shared) {
          setState('idle');
          return;
        }
      }
      let uri: string;
      try {
        await shineAtRest();
        if (stale()) return;
        uri = await captureRef(card, { format: 'png', quality: 1, result: 'tmpfile' });
      } finally {
        setHoldShine(false);
      }
      // The image carries the whole route: on iPhone it is deleted however the sheet ends (the sheet
      // is done with it by then). Android's chooser answers as soon as it is up (or a target is
      // picked), and the target may still be reading the file: there it stays in the cache until
      // the sweep of share images about 10 minutes old (`sweepStaleShareFiles`, at launch and on
      // each return to the front), or the next wipe.
      let handed = false;
      try {
        if (stale()) return;
        handed = true;
        if (!(await shareCardImage(uri))) {
          // No sheet, so nobody is reading it: it goes now.
          handed = false;
          throw new Error('share sheet did not open');
        }
      } finally {
        if (Platform.OS === 'ios' || !handed) removeShareImage(uri);
      }
      if (!stale()) setState('idle');
    } catch {
      if (!stale()) setState('error');
    }
  };

  const map = offered && withMap;
  const mapFailed = map && (state === 'mapError' || (mapStatus === 'failed' && state !== 'busy'));
  // Share image is the sheet's pinned footer, so on a short phone (667 pt, with Show map offered)
  // it stays on screen while the card scrolls above it. A failed map or share says so right above
  // the button, in the footer too, so the driver sees it without scrolling. They keep the layout
  // they would have at the end of the column: 16 pt above the first (the scroller's 8 pt padding
  // and the footer's 8 pt), 16 pt between, 8 pt under the button, and the column's centring.
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      title="Share your drive"
      scroll
      contentStyle={{ paddingBottom: 0 }}
      footer={
        <View style={{ gap: t.space.lg, alignItems: 'center', paddingBottom: t.space.sm }}>
          {mapFailed ? <Banner tone="danger" message="Couldn't load the map. Turn off Show map or try again." testID="share-map-error" /> : null}
          {state === 'error' ? <Banner tone="danger" message="Couldn't share the image. Try again." /> : null}
          <Button label="Share image" icon="share-outline" onPress={share} loading={state === 'busy'} style={{ alignSelf: 'stretch' }} testID="share-image" />
        </View>
      }
      testID="share-sheet"
    >
      <View style={{ gap: t.space.lg, alignItems: 'center' }}>
        <FitPreview fit={fit}>
          {/* The GIF's still, covered by the preview: a capture draws only the card it is given. */}
          {stillFor > 0 ? (
            <View
              pointerEvents="none"
              accessibilityElementsHidden
              importantForAccessibility="no-hide-descendants"
              style={StyleSheet.absoluteFill}
              testID="share-still"
            >
              <ShareCard ref={still} data={data} shine="none" />
            </View>
          ) : null}
          <ShareCard ref={card} data={data} map={map ? { attempt, onStatus: onMapStatus } : null} shine={visible && !holdShine ? 'loop' : 'still'} />
        </FitPreview>
        {offered ? (
          <View style={{ alignSelf: 'stretch' }}>
            <ToggleRow
              title="Show map"
              value={withMap}
              disabled={state === 'busy'}
              onValueChange={(on) => {
                setWithMap(on);
                setState('idle');
                if (on) loadMap();
                else dropWaiters();
              }}
              testID="share-map-toggle"
            />
          </View>
        ) : null}
      </View>
    </Sheet>
  );
}
