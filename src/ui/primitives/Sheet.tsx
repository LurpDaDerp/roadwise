import { useCallback, useEffect, useRef, type ReactNode } from 'react';
import {
  KeyboardAvoidingView,
  type GestureResponderEvent,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useSheetMargin } from '../layout';
import { useTheme } from '../theme';
import { IconButton } from './IconButton';
import { Text } from './Text';

export type SheetProps = {
  visible: boolean;
  /** Called by the close button, a tap on the scrim, a drag down, the screen reader's escape and Android back. */
  onClose: () => void;
  /**
   * Called once, after a close, when the sheet has left the screen. Open a second sheet from here,
   * never in the same render as this one's close: iOS refuses to present a modal while another is
   * still on its way out, and the second sheet would never show.
   */
  onDismiss?: () => void;
  title?: string;
  /** A line under the title. */
  subtitle?: string;
  children: ReactNode;
  /**
   * A long list: 8 pt of room under the content, and a rubber-band pull even when it fits. The
   * content scrolls without it too, once it is taller than the panel. Default false.
   */
  scroll?: boolean;
  /**
   * Pinned under the content, above the home indicator: the sheet's one primary action (a full
   * width ink capsule). It stays put while the content scrolls and rises with the keyboard.
   */
  footer?: ReactNode;
  /** False keeps the sheet open against the scrim, a drag and the close button (a step that must finish). */
  dismissible?: boolean;
  /** Hide the close button (the grabber and the scrim still close it). */
  hideClose?: boolean;
  /** Layout for the content column. */
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
};

/** How far down a drag has to travel (or how fast) before the sheet closes. */
const DISMISS_DISTANCE = 120;
const DISMISS_VELOCITY = 1.1;
/**
 * `onDismiss` comes from the system modal on iOS once the fade-out has finished. Android has no
 * such event (and an iOS modal that never presented sends none), so this long after a close the
 * sheet counts as gone anyway.
 */
export const SHEET_DISMISS_FALLBACK_MS = Platform.OS === 'ios' ? 700 : 250;

/**
 * The bottom sheet: a rounded panel over a dimmed page, with a grabber, a title row with a round
 * close button, content that scrolls once it is taller than the panel, and an optional pinned footer.
 *
 * - Enter and exit: the system modal fades the scrim and panel together (no motion under Reduce
 *   Motion). The panel's resting place never depends on a JS-driven animation, so it is on screen
 *   the moment the modal is: an animation that fails to run cannot leave an invisible modal
 *   swallowing every touch.
 * - Drag the grabber or the title row down to close (a short drag springs back). Tap the scrim,
 *   press the close button, Android back, or the screen reader's escape gesture all close it too.
 * - Keyboard-safe: the panel lifts above the keyboard; `keyboardShouldPersistTaps` keeps a tap on
 *   a button working while a field is focused.
 * - The panel is a modal for VoiceOver / TalkBack and announces its title as a header.
 *
 * Built on `Modal` + Reanimated so it needs no extra dependency and renders under Jest.
 */
export function BottomSheet({
  visible,
  onClose,
  onDismiss,
  title,
  subtitle,
  children,
  scroll = false,
  footer,
  dismissible = true,
  hideClose = false,
  contentStyle,
  testID,
}: SheetProps) {
  const t = useTheme();
  const insets = useSafeAreaInsets();
  const side = useSheetMargin(t.space.sm);
  // Only a drag moves the panel; at rest it sits at 0.
  const y = useSharedValue(0);

  // A close starts the way out; the modal's own dismissal (or the fallback) ends it, once.
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  });
  const leaving = useRef(false);
  const wasVisible = useRef(visible);
  const left = useCallback(() => {
    if (!leaving.current) return;
    leaving.current = false;
    onDismissRef.current?.();
  }, []);
  useEffect(() => {
    const was = wasVisible.current;
    wasVisible.current = visible;
    if (visible) {
      leaving.current = false;
      y.set(0);
      return;
    }
    if (!was) return;
    leaving.current = true;
    const timer = setTimeout(left, SHEET_DISMISS_FALLBACK_MS);
    return () => clearTimeout(timer);
  }, [visible, y, left]);

  // Drag-to-close on the grabber and title row, through the plain responder props: the start of
  // the touch, and the last move, give the distance and the speed at release.
  const touch = useRef<{ y0: number; y: number; t: number; vy: number } | null>(null);
  const settle = () => y.set(withSpring(0, { damping: 22, stiffness: 260, mass: 1 }));
  const dragHandlers = {
    onMoveShouldSetResponder: (e: GestureResponderEvent) => {
      const start = touch.current;
      return !!start && e.nativeEvent.pageY - start.y0 > 6;
    },
    onTouchStart: (e: GestureResponderEvent) => {
      const py = e.nativeEvent.pageY;
      touch.current = { y0: py, y: py, t: e.nativeEvent.timestamp, vy: 0 };
    },
    onResponderMove: (e: GestureResponderEvent) => {
      const s = touch.current;
      if (!s) return;
      const py = e.nativeEvent.pageY;
      const dt = Math.max(1, e.nativeEvent.timestamp - s.t);
      touch.current = { ...s, y: py, t: e.nativeEvent.timestamp, vy: (py - s.y) / dt };
      const dy = py - s.y0;
      // Down follows the finger; up gives only a little, so the sheet feels anchored.
      y.set(dy > 0 ? dy : dy / 6);
    },
    onResponderRelease: () => {
      const s = touch.current;
      touch.current = null;
      if (!s) return;
      const dy = s.y - s.y0;
      if (dismissible && (dy > DISMISS_DISTANCE || s.vy > DISMISS_VELOCITY)) onClose();
      else settle();
    },
    onResponderTerminate: () => {
      touch.current = null;
      settle();
    },
  };

  const panel = useAnimatedStyle(() => ({ transform: [{ translateY: y.value }] }));

  // The room under the last row, above the home indicator.
  const room = Math.max(insets.bottom - t.space.sm, t.space.lg);
  // A sheet with neither `scroll` nor a footer keeps that room inside its scroller: the scroller cuts
  // off whatever is drawn past its edge, so a shadow under the last row (a card's) still spreads into
  // the room, as it does under a plain column.
  const roomInside = !scroll && !footer;

  const content = (
    <View style={[{ gap: t.space.lg, paddingHorizontal: t.space.xl, paddingBottom: footer ? t.space.md : 0 }, contentStyle]}>
      {children}
    </View>
  );
  const close = () => {
    if (dismissible) onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType={t.reduceMotion ? 'none' : 'fade'}
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={close}
      onDismiss={left}
      testID={testID ? `${testID}-modal` : undefined}
    >
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1, justifyContent: 'flex-end' }}>
        <View style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: t.colors.scrim }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Close"
            importantForAccessibility="no"
            accessibilityElementsHidden
            onPress={close}
            style={{ flex: 1 }}
          />
        </View>
        <Animated.View
          testID={testID}
          accessibilityViewIsModal
          onAccessibilityEscape={close}
          style={[
            {
              maxHeight: '92%',
              // t.space.sm on a phone; centred at most 600 pt wide on a large window.
              marginHorizontal: side,
              marginBottom: t.space.sm,
              backgroundColor: t.colors.surface,
              borderRadius: t.radius.xl,
              borderCurve: 'continuous',
              borderWidth: t.scheme === 'dark' ? 1 : 0,
              borderColor: t.colors.divider,
              paddingBottom: roomInside ? 0 : room,
              boxShadow: t.elevation.overlay,
              overflow: 'hidden',
            },
            panel,
          ]}
        >
          <View {...dragHandlers} testID={testID ? `${testID}-handle` : undefined} style={{ paddingTop: t.space.sm, gap: t.space.xs }}>
            <View
              accessibilityElementsHidden
              importantForAccessibility="no"
              testID={testID ? `${testID}-grabber` : undefined}
              style={{
                alignSelf: 'center',
                width: 44,
                height: 5,
                borderRadius: 3,
                backgroundColor: t.colors.border,
              }}
            />
            <View
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: t.space.md,
                paddingLeft: t.space.xl,
                paddingRight: t.space.md,
                paddingBottom: t.space.sm,
                minHeight: 52,
              }}
            >
              <View style={{ flex: 1, gap: 2 }}>
                {title ? (
                  <Text variant="title2" accessibilityRole="header">
                    {title}
                  </Text>
                ) : null}
                {subtitle ? (
                  <Text variant="subhead" tone="muted">
                    {subtitle}
                  </Text>
                ) : null}
              </View>
              {hideClose || !dismissible ? null : (
                <IconButton icon="close" accessibilityLabel="Close" onPress={onClose} variant="surface" size={40} />
              )}
            </View>
          </View>
          {/* Always a scroller, so content taller than the panel (large text, a small phone) scrolls
              instead of running off its bottom edge, the footer with it. Without `scroll` it adds no
              room and no rubber-band, so a sheet that fits looks and feels like a plain column. */}
          <ScrollView
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical={scroll}
            contentContainerStyle={scroll ? { paddingBottom: t.space.sm } : roomInside ? { paddingBottom: room } : undefined}
          >
            {content}
          </ScrollView>
          {footer ? <View style={{ paddingHorizontal: t.space.xl, paddingTop: t.space.sm, gap: t.space.sm }}>{footer}</View> : null}
        </Animated.View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

/** The sheet under its original name. */
export const Sheet = BottomSheet;
