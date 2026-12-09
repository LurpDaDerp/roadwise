import { createContext, useContext, useRef, type ReactNode } from 'react';
import { ScrollView, View, type ViewStyle } from 'react-native';
import Animated from 'react-native-reanimated';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';

import { useKeyboardLift } from '../keyboard';
import { useReadableLayout } from '../layout';
import { useSkyScrollHandler } from '../sky/scroll';
import { useTheme } from '../theme';
import { Text } from './Text';

/** True inside a `Screen sky`: the page's top is the painted sky, so its title is white. */
const OnSky = createContext(false);

/** Whether this screen is drawn over the page sky (inside `Screen sky`). */
export function useOnSky(): boolean {
  return useContext(OnSky);
}

/**
 * A screen's large title (title1, a header for screen readers) with an optional trailing control
 * (an avatar, an icon button). Over the page sky (inside `Screen sky`, or with `onSky`) it uses the
 * white `onSky` ink, which reads on every backdrop stop at AA; elsewhere the page ink.
 */
export function ScreenTitle({
  children,
  trailing,
  onSky,
  testID,
}: {
  children: ReactNode;
  trailing?: ReactNode;
  /** Force the sky ink (a tab screen that is not a `Screen sky`). Defaults to the screen's. */
  onSky?: boolean;
  testID?: string;
}) {
  const t = useTheme();
  const inherited = useOnSky();
  const sky = onSky ?? inherited;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: t.space.md }}>
      <Text variant="title1" accessibilityRole="header" tone={sky ? 'onSky' : 'default'} style={{ flex: 1 }} testID={testID}>
        {children}
      </Text>
      {trailing}
    </View>
  );
}

/**
 * The page every screen starts from: the scheme background, safe-area top, 16 pt gutters.
 *
 * Top, left and right come from the native `SafeAreaView`, which measures its own overlap with the
 * status bar and notch, so a screen under a navigation header is not padded twice. The bottom inset
 * is folded into the content padding instead: on Face ID phones the home indicator sits inside the
 * window, and the one bottom-anchored primary action every screen carries has to clear it. Keeping
 * it in the content rather than the container lets a scrolling screen still scroll beneath the
 * indicator, as the rest of the platform does. Tab screens pass `bottomInset={false}`: the tab bar
 * sits between them and the indicator and pads itself.
 *
 * On a large window (`ui/layout`: a foldable or an iPhone Duo opened, a tablet-sized Android
 * window) the content keeps to one centred column at most 632 pt wide, gutters included; the page's
 * ground still fills the window. On a phone the margin is 0.
 *
 * The keyboard: on iPhone a scrolling screen insets itself (`automaticallyAdjustKeyboardInsets`).
 * On Android, which draws edge to edge and is not resized for the keyboard, the page pads its
 * bottom by however far the keyboard covers it (`useKeyboardLift`), so the scroll view ends at the
 * keyboard's top and keeps the focused field in sight; the home-indicator inset is dropped while it
 * is up, since the keyboard covers the navigation bar too.
 */
export function Screen({
  children,
  scroll = false,
  padded = true,
  bottomInset = true,
  sky = false,
  title,
  testID,
}: {
  children: ReactNode;
  scroll?: boolean;
  padded?: boolean;
  /** Clear the home indicator. Off inside the tab bar, which owns that inset. */
  bottomInset?: boolean;
  /**
   * A tab screen: no ground of its own, so the sky drawn behind the tabs shows through, and its
   * `ScreenTitle` (or `title`) draws in the white `onSky` ink.
   */
  sky?: boolean;
  /** The screen's large title, first in the content (white on the sky for a `sky` screen). */
  title?: string;
  /** Lands on the content container, the element that carries the padding. */
  testID?: string;
}) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const page = useRef<View>(null);
  const lift = useKeyboardLift(page);
  // A large window (a foldable or iPhone Duo opened) keeps the page in one centred column; 0 on a phone.
  const { margin } = useReadableLayout();
  const pad = padded ? t.space.lg : 0;
  const content: ViewStyle = {
    flexGrow: 1,
    paddingHorizontal: pad + margin,
    paddingTop: pad,
    paddingBottom: pad + (bottomInset && lift === 0 ? insets.bottom : 0),
    gap: t.space.lg,
  };

  const body = (
    <>
      {title ? <ScreenTitle>{title}</ScreenTitle> : null}
      {children}
    </>
  );

  return (
    <OnSky.Provider value={sky}>
      <SafeAreaView
        ref={page}
        style={{ flex: 1, backgroundColor: sky ? 'transparent' : t.colors.bg, ...(lift > 0 ? { paddingBottom: lift } : null) }}
        edges={['top', 'left', 'right']}
      >
        {scroll && sky ? (
          <SkyScroll content={content} testID={testID}>
            {body}
          </SkyScroll>
        ) : scroll ? (
          <ScrollView
            contentContainerStyle={content}
            keyboardShouldPersistTaps="handled"
            automaticallyAdjustKeyboardInsets
            showsVerticalScrollIndicator={false}
            testID={testID}
          >
            {body}
          </ScrollView>
        ) : (
          <View style={content} testID={testID}>
            {body}
          </View>
        )}
      </SafeAreaView>
    </OnSky.Provider>
  );
}

/** A sky screen's scroll view: the sky behind the tabs scrolls with it (see `sky/scroll`). */
function SkyScroll({ content, testID, children }: { content: ViewStyle; testID?: string; children: ReactNode }) {
  const onScroll = useSkyScrollHandler();
  return (
    <Animated.ScrollView
      contentContainerStyle={content}
      keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets
      showsVerticalScrollIndicator={false}
      onScroll={onScroll}
      scrollEventThrottle={16}
      testID={testID}
    >
      {children}
    </Animated.ScrollView>
  );
}
