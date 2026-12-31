import React, { useCallback, useImperativeHandle } from 'react';
import { StyleSheet, useWindowDimensions, View } from 'react-native';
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
  /** Covers the page below its header. */
  stage?: React.ReactNode;
  /** The stage owns the page: assistive technology skips what is under it. */
  covered?: boolean;
  testID?: string;
}>>(function SetupPage({ title, onBack, headerRight, children, anchored, footer, stage, covered = false, testID }, handle) {
  const { theme: { colors } } = useAppTheme();
  const insets = useSetupInsets();
  const reducedMotion = useReducedMotion();
  const { height: windowHeight } = useWindowDimensions();
  // iPad follows the native keyboard frame; the controller can miss a floating one there.
  const reveal = useKeyboardRevealScroll({ clearance: Space.sm, enabled: !isIPad });
  const { scrollRef, anchorRef, offset, measureAnchor } = reveal;
  const revealAnchor = useCallback(() => {
    anchorRef.current?.measureInWindow((_x, y, _width, height) => {
      const hidden = y + height + Space.lg - (windowHeight - insets.bottom);
      if (hidden > 0) scrollRef.current?.scrollTo({ y: offset.value + hidden, animated: !reducedMotion });
    });
  }, [anchorRef, insets.bottom, offset, reducedMotion, scrollRef, windowHeight]);
  useImperativeHandle(handle, () => ({ revealAnchor }), [revealAnchor]);
  return (
    <View testID={testID} style={[styles.screen, insets.frame, { backgroundColor: colors.canvasGrouped }]}>
      <FlowHeader testID="onboarding-back" onBack={onBack} title={title} right={headerRight} />
      <View style={styles.screen}>
        <KeyboardAvoidingView enabled={!isIPad} behavior="padding" automaticOffset style={styles.screen}
          accessibilityElementsHidden={covered} importantForAccessibility={covered ? 'no-hide-descendants' : 'auto'}>
          <Reanimated.ScrollView ref={scrollRef} testID="onboarding-scroll" style={styles.screen}
            contentContainerStyle={[styles.content, { paddingBottom: insets.scrollEnd }]}
            automaticallyAdjustKeyboardInsets={isIPad} automaticallyAdjustContentInsets={false}
            keyboardDismissMode={isIPad ? 'on-drag' : 'interactive'} keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {children}
            {anchored ? <View ref={anchorRef} testID="onboarding-anchor" collapsable={false} onLayout={measureAnchor}>{anchored(measureAnchor)}</View> : null}
            {footer ? <View style={styles.footer}>{footer}</View> : null}
          </Reanimated.ScrollView>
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
  footer: { flexGrow: 1, justifyContent: 'flex-end', alignItems: 'center', paddingTop: Space.md },
});
