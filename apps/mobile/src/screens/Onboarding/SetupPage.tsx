import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Reanimated, { useReducedMotion } from 'react-native-reanimated';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { FlowHeader } from '../../components/ui/SetupPrimitives';
import { useKeyboardRevealScroll } from '../../components/ui/useKeyboardRevealScroll';
import { useAppTheme } from '../../theme';
import { Space } from '../../theme/tokens';
import { isIPad } from '../../utils/platform';
import { useSetupInsets } from './useSetupInsets';

/** Setup reads as one column on a wide pane. */
const COLUMN_WIDTH = 520;
const SETTLE_MS = 80;

export type SetupPageHandle = Readonly<{
  /** Brings the page's `anchored` region fully on screen, moving no further than needed. */
  revealAnchor: () => void;
}>;

/**
 * The frame every pairing page shares: the header, one scrolling column on the grouped canvas and the
 * keyboard. `anchored` is the region that stays above the keyboard (the code and what it answered).
 */
export const SetupPage = React.forwardRef<SetupPageHandle, Readonly<{
  title?: string;
  onBack?: () => void;
  headerRight?: React.ReactNode;
  children: React.ReactNode;
  anchored?: (measure: () => void) => React.ReactNode;
  footer?: React.ReactNode;
  /** Keeps the footer on screen while the rest scrolls, for a page whose one action is down there. */
  pinFooter?: boolean;
  /** Covers the page below its header. */
  stage?: React.ReactNode;
  /** The stage owns the page: assistive technology skips what is under it. */
  covered?: boolean;
  testID?: string;
}>>(function SetupPage({ title, onBack, headerRight, children, anchored, footer, pinFooter = false, stage, covered = false, testID }, handle) {
  const { theme: { colors } } = useAppTheme();
  const insets = useSetupInsets();
  const reducedMotion = useReducedMotion();
  const body = useRef<View>(null);
  const viewport = useRef(0);
  // Setup pages fill the window, so the header is all that lies above the body. The keyboard view's own
  // `automaticOffset` alternates between this and zero on iOS, which hides the end of the page.
  const [bodyTop, setBodyTop] = useState(0);
  // iPad follows the native keyboard frame; the controller can miss a floating one there.
  const reveal = useKeyboardRevealScroll({ clearance: Space.sm, enabled: !isIPad });
  const { scrollRef, anchorRef, offset, measureAnchor } = reveal;
  const revealAnchor = useCallback(() => {
    body.current?.measureInWindow((_bodyX, top) => {
      anchorRef.current?.measureInWindow((_x, y, _width, height) => {
        // The keyboard shortens the viewport, so its own height is the space that can be read.
        const hidden = y + height + Space.sm - (top + viewport.current);
        if (hidden > 0) scrollRef.current?.scrollTo({ y: offset.value + hidden, animated: !reducedMotion });
      });
    });
  }, [anchorRef, offset, reducedMotion, scrollRef]);
  // The scroll that follows the keyboard is lost while the page is still too tall to scroll, so check
  // once the keyboard has finished taking its space.
  const settled = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (settled.current) clearTimeout(settled.current); }, []);
  const resize = (height: number) => {
    const shorter = height < viewport.current;
    viewport.current = height;
    if (settled.current) clearTimeout(settled.current);
    if (shorter) settled.current = setTimeout(revealAnchor, SETTLE_MS);
  };
  useImperativeHandle(handle, () => ({ revealAnchor }), [revealAnchor]);
  return (
    <View testID={testID} style={[styles.screen, insets.frame, { backgroundColor: colors.canvasGrouped }]}>
      <FlowHeader testID="onboarding-back" onBack={onBack} title={title} right={headerRight} />
      <View ref={body} collapsable={false} style={styles.screen} onLayout={({ nativeEvent }) => setBodyTop(nativeEvent.layout.y)}>
        <KeyboardAvoidingView enabled={!isIPad} behavior="padding" keyboardVerticalOffset={bodyTop} style={styles.screen}
          accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
          <Reanimated.ScrollView ref={scrollRef} testID="onboarding-scroll" style={styles.screen}
            onLayout={({ nativeEvent }) => resize(nativeEvent.layout.height)}
            contentContainerStyle={[styles.content, { paddingBottom: pinFooter ? 0 : insets.scrollEnd }]}
            automaticallyAdjustKeyboardInsets={isIPad} automaticallyAdjustContentInsets={false}
            keyboardDismissMode={isIPad ? 'on-drag' : 'interactive'} keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {children}
            {anchored ? <View ref={anchorRef} testID="onboarding-anchor" collapsable={false} onLayout={measureAnchor}>{anchored(measureAnchor)}</View> : null}
            {footer && !pinFooter ? <View style={styles.footer}>{footer}</View> : null}
          </Reanimated.ScrollView>
          {footer && pinFooter ? <View style={[styles.pinned, { paddingBottom: insets.scrollEnd }]}>{footer}</View> : null}
        </KeyboardAvoidingView>
        {stage}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { flexGrow: 1, width: '100%', maxWidth: COLUMN_WIDTH, alignSelf: 'center', paddingHorizontal: Space.lg },
  // Quiet exits sit at the bottom of a tall screen and follow the content on a short one.
  pinned: { width: '100%', maxWidth: COLUMN_WIDTH, alignSelf: 'center', alignItems: 'center', paddingHorizontal: Space.lg, paddingTop: Space.md },
  footer: { flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center', paddingTop: Space.md },
});
