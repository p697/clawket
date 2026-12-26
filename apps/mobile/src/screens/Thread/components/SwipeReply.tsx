import { useWorkspaceLayout } from '../../../navigation/workspace-context';
import React, { useCallback, useLayoutEffect, useMemo, useRef } from 'react';
import { I18nManager, StyleSheet, useWindowDimensions } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  cancelAnimation, Easing, runOnJS, useAnimatedStyle, useReducedMotion, useSharedValue, withTiming,
} from 'react-native-reanimated';
import { Reply } from 'lucide-react-native';
import { triggerSelectionHaptic } from '../../../services/haptics';
import { useAppTheme } from '../../../theme';
import { IconSize, Motion, Radius, Space } from '../../../theme/tokens';
import type { UiMessage } from '../../../types/chat';
import { REPLY_SWIPE, replyDrag, replyReady } from '../replySwipe';

type Props = Readonly<{
  children: React.ReactNode;
  message: UiMessage;
  onReply?: (message: UiMessage) => void;
}>;

/** The row never slides open. Release above the threshold to prepare a draft,
 * or slide back and let the row settle without changing the composer. */
export function SwipeReply({ children, message, onReply }: Props) {
  const { theme: { colors } } = useAppTheme();
  const rtl = I18nManager.isRTL;
  const { width } = useWindowDimensions();
  const { paneWidth } = useWorkspaceLayout();
  const reduce = useReducedMotion();
  const drag = useSharedValue(0);
  const ready = useSharedValue(false);
  const owner = useSharedValue(0);
  const started = useSharedValue(0);
  const ticked = useSharedValue(false);
  const revision = useRef(0);
  const target = useRef<Pick<Props, 'message' | 'onReply'> | null>(null);
  // FlashList can recycle a row while a UI-thread gesture is still pending.
  // Neither a recycled message nor a new editor may inherit the release.
  useLayoutEffect(() => {
    target.current = { message, onReply };
    owner.value = ++revision.current;
    cancelAnimation(drag);
    drag.value = 0;
    ready.value = false;
    return () => { target.current = null; };
  }, [message, onReply, width, paneWidth, drag, ready, owner]);
  const commit = useCallback((token: number) => {
    const current = target.current;
    if (current && token === revision.current) current.onReply?.(current.message);
  }, []);
  const enabled = !!onReply;
  const pan = useMemo(() => Gesture.Pan()
    .enabled(enabled)
    .maxPointers(1)
    .hitSlop({ left: -REPLY_SWIPE.edge, right: -REPLY_SWIPE.edge })
    .activeOffsetX(rtl ? REPLY_SWIPE.activate : -REPLY_SWIPE.activate)
    .failOffsetX(rtl ? -REPLY_SWIPE.drift : REPLY_SWIPE.drift)
    .failOffsetY([-REPLY_SWIPE.drift, REPLY_SWIPE.drift])
    .onBegin(() => {
      started.value = owner.value;
      ticked.value = false;
    })
    .onStart(() => {
      cancelAnimation(drag);
    })
    .onUpdate(event => {
      if (started.value !== owner.value) return;
      const amount = replyDrag(event.translationX, rtl);
      drag.value = amount;
      ready.value = replyReady(amount, event.translationY, event.numberOfPointers);
      if (ready.value && !ticked.value) {
        ticked.value = true;
        runOnJS(triggerSelectionHaptic)();
      }
    })
    .onEnd((event, success) => {
      if (success && started.value === owner.value && ready.value
        && replyReady(replyDrag(event.translationX, rtl), event.translationY, event.numberOfPointers)) {
        runOnJS(commit)(started.value);
      }
    })
    .onFinalize(() => {
      if (!started.value) return;
      started.value = 0;
      ready.value = false;
      if (!drag.value) return;
      drag.value = reduce ? 0 : withTiming(0, { duration: Motion.duration.fast, easing: Easing.out(Easing.cubic) });
    }), [commit, drag, enabled, owner, ready, reduce, rtl, started, ticked]);
  const slide = useAnimatedStyle(() => ({
    transform: [{ translateX: reduce ? 0 : drag.value * (rtl ? 1 : -1) }],
  }));
  const hint = useAnimatedStyle(() => {
    const progress = Math.min(1, drag.value / REPLY_SWIPE.distance);
    return {
      // A diagonal drag can cross the distance threshold yet cancel a reply.
      // Show the fully lit arrow only while releasing would actually quote.
      opacity: ready.value ? 1 : reduce ? 0 : progress * 0.6,
      transform: [{ scale: reduce ? 1 : 0.72 + progress * 0.28 }, { scaleX: rtl ? -1 : 1 }],
    };
  });
  return (
    <GestureDetector gesture={pan}>
      <Animated.View collapsable={false} testID={`swipe-reply-${message.id}`}>
        {/* With the bubble still in place, the full-size hint would be behind
            outgoing texts. Use only the row's empty trailing inset. */}
        <Animated.View accessible={false} pointerEvents="none" testID="reply-swipe-hint"
          style={[styles.reply, reduce && styles.still, { backgroundColor: colors.surface }, hint]}>
          <Reply color={colors.ink} size={reduce ? IconSize.sm : IconSize.md} strokeWidth={1.75} />
        </Animated.View>
        <Animated.View style={slide}>{children}</Animated.View>
      </Animated.View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  reply: {
    position: 'absolute', end: Space.md, top: '50%', marginTop: -16,
    width: 32, height: 32, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center',
  },
  still: {
    end: 0, width: Space.lg, height: Space.lg, marginTop: -Space.lg / 2,
  },
});
