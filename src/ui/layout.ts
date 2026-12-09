// How a page fits windows wider than a phone: a large window (a foldable's inner screen, an
// iPhone Duo opened, a tablet-sized Android window, either way up) keeps each page in one centred
// column no wider than a large phone's page, so cards, charts and the tab bar keep their phone
// proportions instead of stretching edge to edge.
//
// Every value here is the old one on a phone: a window is large only when its shorter side is at
// least 600 pt (Android's own line for a large screen). No phone reaches that, either way up
// (the widest, an Android phone at its smallest display size, is about 512 dp), so phones, a
// phone turned sideways, an iPhone Duo's outer screen and a foldable's cover screen all lay out
// exactly as before.
import { useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { tokens } from './tokens';

/** A window is large when its shorter side is at least this (Android's large-screen line). */
export const LARGE_WINDOW_MIN_PT = 600;
/** The widest content column inside a page's 16 pt gutters on a large window. */
export const READABLE_CONTENT_PT = 600;
/** The widest page (the content column and its gutters) on a large window. */
export const READABLE_PAGE_PT = READABLE_CONTENT_PT + 2 * tokens.space.lg;
/** A bottom sheet's panel at most this wide on a large window. */
export const SHEET_MAX_PT = READABLE_CONTENT_PT;

const finite = (v: number): number => (Number.isFinite(v) ? v : 0);

/** A large window: the shorter side at least {@link LARGE_WINDOW_MIN_PT}. Never on a phone. */
export function isLargeWindow(width: number, height: number): boolean {
  return Math.min(finite(width), finite(height)) >= LARGE_WINDOW_MIN_PT;
}

/**
 * The extra margin each side of a page, past its safe area, that keeps the page (content and
 * gutters) at most {@link READABLE_PAGE_PT} wide: 0 on every window that isn't large.
 */
export function readableMargin(width: number, height: number, insetLeft = 0, insetRight = 0): number {
  if (!isLargeWindow(width, height)) return 0;
  const room = finite(width) - finite(insetLeft) - finite(insetRight);
  return Math.max(0, Math.floor((room - READABLE_PAGE_PT) / 2));
}

/**
 * The page's width for sizing its content: the window's width, or {@link READABLE_PAGE_PT} when
 * a large window narrows the page to its column.
 */
export function readablePageWidth(width: number, height: number, insetLeft = 0, insetRight = 0): number {
  return readableMargin(width, height, insetLeft, insetRight) > 0 ? READABLE_PAGE_PT : width;
}

/**
 * A bottom sheet's side margin: `base` (8 pt), or on a large window as much as keeps the panel at
 * most {@link SHEET_MAX_PT} wide, centred.
 */
export function sheetMargin(width: number, height: number, base: number): number {
  if (!isLargeWindow(width, height)) return base;
  return Math.max(base, Math.floor((finite(width) - SHEET_MAX_PT) / 2));
}

/** The page's readable margin and width for the current window and safe area. */
export function useReadableLayout(): { margin: number; pageWidth: number } {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  return {
    margin: readableMargin(width, height, insets.left, insets.right),
    pageWidth: readablePageWidth(width, height, insets.left, insets.right),
  };
}

/** A bottom sheet's side margin for the current window (see {@link sheetMargin}). */
export function useSheetMargin(base: number): number {
  const { width, height } = useWindowDimensions();
  return sheetMargin(width, height, base);
}
