import { cleanup, render, screen } from '@testing-library/react-native';
import type { ReactElement } from 'react';
import { StyleSheet, Text } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { shareCardScale } from '@/features/drives/ShareCard';
import {
  isLargeWindow,
  READABLE_PAGE_PT,
  readableMargin,
  readablePageWidth,
  SHEET_MAX_PT,
  sheetMargin,
} from '@/ui/layout';
import { FloatingTabBar, type FloatingTabBarProps } from '@/ui/nav/FloatingTabBar';
import { Screen } from '@/ui/primitives/Screen';
import { BottomSheet } from '@/ui/primitives/Sheet';
import { ThemeProvider } from '@/ui/theme';
import { tokens } from '@/ui/tokens';

const mockWindow = jest.fn(() => ({ width: 390, height: 844, scale: 3, fontScale: 1 }));
jest.mock('react-native/Libraries/Utilities/useWindowDimensions', () => ({ __esModule: true, default: () => mockWindow() }));

type Win = { name: string; w: number; h: number; ins: { top: number; bottom: number; left: number; right: number } };

/** Phones as they are today, each way up: every value must be the old one. */
const PHONES: Win[] = [
  { name: 'iPhone 13/14 (390 × 844)', w: 390, h: 844, ins: { top: 47, bottom: 34, left: 0, right: 0 } },
  { name: 'iPhone 15/16 (393 × 852)', w: 393, h: 852, ins: { top: 59, bottom: 34, left: 0, right: 0 } },
  { name: 'iPhone Pro Max/Plus (430 × 932)', w: 430, h: 932, ins: { top: 59, bottom: 34, left: 0, right: 0 } },
  { name: 'iPhone 16/17 Pro Max (440 × 956)', w: 440, h: 956, ins: { top: 62, bottom: 34, left: 0, right: 0 } },
  { name: 'iPhone SE (375 × 667)', w: 375, h: 667, ins: { top: 20, bottom: 0, left: 0, right: 0 } },
  { name: 'iPhone mini (375 × 812)', w: 375, h: 812, ins: { top: 50, bottom: 34, left: 0, right: 0 } },
  { name: 'Android (360 × 800)', w: 360, h: 800, ins: { top: 24, bottom: 48, left: 0, right: 0 } },
  { name: 'Android (412 × 915)', w: 412, h: 915, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
  { name: 'Android at its smallest display size (512 × 1138)', w: 512, h: 1138, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
  { name: 'foldable cover screen (344 × 882)', w: 344, h: 882, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
  { name: 'iPhone Duo outer screen (466 × 678)', w: 466, h: 678, ins: { top: 0, bottom: 20, left: 0, right: 84 } },
  { name: 'iPhone 15 turned (852 × 393)', w: 852, h: 393, ins: { top: 0, bottom: 21, left: 59, right: 59 } },
  { name: 'iPhone Pro Max turned (932 × 430)', w: 932, h: 430, ins: { top: 0, bottom: 21, left: 59, right: 59 } },
  { name: 'Android turned (915 × 412)', w: 915, h: 412, ins: { top: 24, bottom: 0, left: 0, right: 48 } },
];

/** Windows larger than any phone. */
const LARGE: Win[] = [
  { name: 'iPhone Duo inner screen (669 × 951)', w: 669, h: 951, ins: { top: 24, bottom: 20, left: 0, right: 0 } },
  { name: 'iPhone Duo inner screen turned (951 × 669)', w: 951, h: 669, ins: { top: 24, bottom: 20, left: 0, right: 0 } },
  { name: 'foldable inner screen (673 × 841)', w: 673, h: 841, ins: { top: 32, bottom: 24, left: 0, right: 0 } },
  { name: 'foldable inner screen turned (841 × 673)', w: 841, h: 673, ins: { top: 24, bottom: 24, left: 0, right: 0 } },
  { name: 'Android tablet (1280 × 800)', w: 1280, h: 800, ins: { top: 24, bottom: 48, left: 0, right: 0 } },
];

describe('the sizing rules', () => {
  test.each(PHONES)('$name is not a large window: no margin, the page is the window, sheets keep their 8 pt', ({ w, h, ins }) => {
    expect(isLargeWindow(w, h)).toBe(false);
    expect(readableMargin(w, h, ins.left, ins.right)).toBe(0);
    expect(readablePageWidth(w, h, ins.left, ins.right)).toBe(w);
    expect(sheetMargin(w, h, 8)).toBe(8);
  });

  test.each(LARGE)('$name is a large window: the page keeps to a centred column at most 632 pt wide, a sheet at most 600', ({ w, h, ins }) => {
    expect(isLargeWindow(w, h)).toBe(true);
    const m = readableMargin(w, h, ins.left, ins.right);
    const page = w - ins.left - ins.right - 2 * m;
    expect(page).toBeLessThanOrEqual(READABLE_PAGE_PT + 1);
    expect(page).toBeGreaterThanOrEqual(Math.min(READABLE_PAGE_PT, w - ins.left - ins.right));
    expect(readablePageWidth(w, h, ins.left, ins.right)).toBe(m > 0 ? READABLE_PAGE_PT : w);
    const s = sheetMargin(w, h, 8);
    expect(s).toBeGreaterThanOrEqual(8);
    expect(w - 2 * s).toBeLessThanOrEqual(SHEET_MAX_PT + 1);
  });

  test('a large window just wider than the column gets no margin; a wider one centres it', () => {
    expect(readableMargin(632, 900)).toBe(0);
    expect(readableMargin(640, 900)).toBe(4);
    expect(readableMargin(951, 669)).toBe(159);
    expect(readableMargin(NaN, NaN)).toBe(0);
  });

  test('the share preview keeps its full size from 352 pt wide (every iPhone, every common Android phone) and shrinks only below', () => {
    for (const w of [352, 360, 375, 390, 393, 430, 440, 466, 512, 669, 951]) expect(shareCardScale(w)).toBe(1);
    expect(shareCardScale(344)).toBeCloseTo(312 / 320);
    expect(shareCardScale(320)).toBeCloseTo(0.9);
    expect(shareCardScale(0)).toBe(1);
  });
});

const tabProps = (): FloatingTabBarProps => {
  const routes = ['home', 'analytics'].map((name) => ({ key: `${name}-k`, name }));
  return {
    state: { index: 0, routes },
    descriptors: Object.fromEntries(routes.map((r) => [r.key, { options: { title: r.name } }])),
    navigation: { emit: () => ({ defaultPrevented: false }), navigate: () => {} },
    insets: { bottom: 34 },
  };
};

const at = (win: Win, ui: ReactElement) => {
  mockWindow.mockReturnValue({ width: win.w, height: win.h, scale: 3, fontScale: 1 });
  return render(
    <SafeAreaProvider initialMetrics={{ insets: win.ins, frame: { x: 0, y: 0, width: win.w, height: win.h } }}>
      <ThemeProvider scheme="light" reduceMotion>
        {ui}
      </ThemeProvider>
    </SafeAreaProvider>
  );
};

describe('phones look exactly as before', () => {
  // The portrait phones (the pages are held upright on a phone).
  const upright = PHONES.filter((p) => p.h > p.w);

  test.each(upright)('$name: a page keeps its 16 pt gutters (0 unpadded), scrolling or not', async (win) => {
    await at(
      win,
      <Screen testID="page">
        <Text>body</Text>
      </Screen>
    );
    expect(StyleSheet.flatten(screen.getByTestId('page').props.style)).toMatchObject({ paddingHorizontal: tokens.space.lg });
    await cleanup();
    await at(
      win,
      <Screen scroll testID="page">
        <Text>body</Text>
      </Screen>
    );
    expect(screen.getByTestId('page').props.contentContainerStyle).toMatchObject({ paddingHorizontal: tokens.space.lg });
    await cleanup();
    await at(
      win,
      <Screen padded={false} testID="page">
        <Text>body</Text>
      </Screen>
    );
    expect(StyleSheet.flatten(screen.getByTestId('page').props.style)).toMatchObject({ paddingHorizontal: 0 });
  });

  // Every phone either way up, sideways ones with their 48 to 59 pt side insets included (only the
  // Duo's upright outer screen, with its side column, steps in: the test at the end).
  test.each(PHONES.filter((p) => !(p.h > p.w && (p.ins.left > 0 || p.ins.right > 0))))('$name: the tab bar keeps its 24 pt sides', async (win) => {
    await at(win, <FloatingTabBar {...tabProps()} />);
    const band = StyleSheet.flatten(screen.getByTestId('tab-bar').parent!.props.style);
    expect(band).toMatchObject({ paddingLeft: 24, paddingRight: 24 });
  });

  test.each(PHONES)('$name: a bottom sheet keeps its 8 pt sides', async (win) => {
    await at(
      win,
      <BottomSheet visible onClose={() => {}} title="Sheet" testID="sheet">
        <Text>body</Text>
      </BottomSheet>
    );
    expect(StyleSheet.flatten(screen.getByTestId('sheet').props.style)).toMatchObject({ marginHorizontal: tokens.space.sm });
  });
});

describe('a large window keeps each page to a centred column', () => {
  test.each(LARGE)('$name: the page, the tab bar and a sheet', async (win) => {
    const m = readableMargin(win.w, win.h, win.ins.left, win.ins.right);
    await at(
      win,
      <Screen scroll testID="page">
        <Text>body</Text>
      </Screen>
    );
    expect(screen.getByTestId('page').props.contentContainerStyle).toMatchObject({ paddingHorizontal: tokens.space.lg + m });
    await cleanup();
    await at(win, <FloatingTabBar {...tabProps()} />);
    expect(StyleSheet.flatten(screen.getByTestId('tab-bar').parent!.props.style)).toMatchObject({ paddingLeft: 24 + m, paddingRight: 24 + m });
    await cleanup();
    await at(
      win,
      <BottomSheet visible onClose={() => {}} title="Sheet" testID="sheet">
        <Text>body</Text>
      </BottomSheet>
    );
    expect(StyleSheet.flatten(screen.getByTestId('sheet').props.style)).toMatchObject({ marginHorizontal: sheetMargin(win.w, win.h, 8) });
  });
});

test('the tab bar keeps clear of a side safe area (an iPhone Duo outer screen built to fill it)', async () => {
  await at({ name: 'duo outer', w: 466, h: 678, ins: { top: 0, bottom: 20, left: 0, right: 84 } }, <FloatingTabBar {...tabProps()} />);
  expect(StyleSheet.flatten(screen.getByTestId('tab-bar').parent!.props.style)).toMatchObject({ paddingLeft: 24, paddingRight: 24 + 84 });
});
