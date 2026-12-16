import React, { useLayoutEffect, useRef } from 'react';
import { I18nManager, StyleSheet, type View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
  type SharedValue,
} from 'react-native-reanimated';
import { Motion, Space } from '../../theme/tokens';

export type MessageEntranceMotion = 'opening' | 'sent' | 'reply';

const REPLY_ENTRANCE_OFFSET = Space.sm;
const SEND = Motion.send;
const SEND_EASING_X = Easing.bezier(SEND.curveX[0], SEND.curveX[1], SEND.curveX[2], SEND.curveX[3]);
const SEND_EASING_Y = Easing.bezier(SEND.curveY[0], SEND.curveY[1], SEND.curveY[2], SEND.curveY[3]);

export type MessageEntranceProps = Readonly<{
  /** Identity of the rendered row; a change re-arms the entrance for a recycled cell. */
  animationKey: string;
  /**
   * Latched per `animationKey` so a later re-render cannot abort the motion.
   * Pass whether the entrance is still to play (armed and not yet claimed):
   * a row that will move starts from its first frame.
   */
  animate: boolean;
  /** Conversation-owned claim survives recycled cells and row remounts. */
  claimEntrance?: (key: string) => boolean;
  motion: MessageEntranceMotion;
  /** Room between this row at rest and the edges of the visible timeline. */
  sendRoom?: (row: View) => { inline: number; below: number } | undefined;
  testID?: string;
  children: React.ReactNode;
}>;

/**
 * A new row's entrance, played once per identity (A+ chat design, owner-approved
 * prototype 2026-09-30). The user's own message flies in from the composer:
 * its X and Y follow separate curves to draw an arc, and it grows from 94%
 * about its bottom trailing corner. When the composer or the leading edge
 * would hide the start, shorten both legs and keep the text opaque. The
 * opening message lands by the header, far from that edge, so keep it legible
 * and travel only the last part of the arc. A reply rises a few points at full
 * size. Reduced motion leaves the opening and replies still, and fades later
 * sends in place. A latched identity never replays, so
 * delivery and history updates cannot hide or shrink a row that has landed.
 */
export function MessageEntrance({ animationKey, animate, claimEntrance, motion, sendRoom, testID, children }: MessageEntranceProps): React.JSX.Element {
  const playRef = useRef({ animationKey, animate, motion });
  // FlashList reuses this instance for other rows. Latch intent here, but
  // reset shared animation state only after React commits the new identity.
  if (playRef.current.animationKey !== animationKey) {
    playRef.current = { animationKey, animate, motion };
  }
  const plays = playRef.current.animate;
  const Entry = plays && playRef.current.motion === 'sent' && sendRoom ? BoundedSend : EntranceView;
  // A row that enters gets its own animated view, created at the motion's
  // first frame. A reused cell's animated values would otherwise show the new
  // row in place for one frame before it moved (device recording 2026-10-01).
  // Settled rows share one identity, so recycling them stays a plain update.
  return (
    <Entry key={plays ? `enter:${animationKey}` : 'settled'} animationKey={animationKey} plays={plays}
      claimEntrance={claimEntrance} motion={playRef.current.motion} sendRoom={sendRoom} testID={testID}>
      {children}
    </Entry>
  );
}

type EntryProps = Omit<MessageEntranceProps, 'animate'> & { plays: boolean };

// Only a new outgoing cell needs another value on the UI thread.
function BoundedSend(props: EntryProps) {
  const flight = useSharedValue(1);
  return <EntranceView {...props} flight={flight} />;
}

function EntranceView({ animationKey, plays, claimEntrance, motion, sendRoom, flight, testID, children }:
  EntryProps & { flight?: SharedValue<number> }): React.JSX.Element {
  const row = useRef<View>(null);
  const reduceMotion = useReducedMotion();
  const sent = motion !== 'reply';
  const opening = motion === 'opening';
  const still = reduceMotion && motion !== 'sent';
  const moves = plays && !still;
  const progress = useSharedValue(moves ? 0 : 1);
  const progressX = useSharedValue(moves && sent && !reduceMotion ? 0 : 1);

  useLayoutEffect(() => {
    cancelAnimation(progress);
    cancelAnimation(progressX);
    if (!plays || (claimEntrance && !claimEntrance(animationKey)) || still) {
      progress.value = 1;
      progressX.value = 1;
      return undefined;
    }
    progress.value = 0;
    progressX.value = 0;
    if (reduceMotion) {
      progress.value = withTiming(1, { duration: Motion.morph.duration });
      progressX.value = 1;
    } else if (sent) {
      if (flight) {
        // Read the committed native layout once. Do not wait for onLayout,
        // remeasure during a scroll or replay when the keyboard moves.
        const room = row.current && sendRoom?.(row.current);
        flight.value = room
          ? Math.max(0, Math.min(1, room.inline / SEND.offsetX, room.below / SEND.offsetY))
          : Math.min(Space.md / SEND.offsetX, Space.lg / SEND.offsetY);
      }
      progress.value = withTiming(1, { duration: SEND.duration, easing: SEND_EASING_Y });
      progressX.value = withTiming(1, { duration: SEND.duration, easing: SEND_EASING_X });
    } else {
      progress.value = withTiming(1, { duration: Motion.duration.normal, easing: Easing.out(Easing.cubic) });
      progressX.value = 1;
    }
    return () => {
      cancelAnimation(progress);
      cancelAnimation(progressX);
    };
  }, [animationKey, claimEntrance, plays, sent, progress, progressX, reduceMotion, still, sendRoom, flight]);

  const animatedStyle = useAnimatedStyle(() => {
    const y = progress.value;
    if (!sent) return { opacity: 1, transform: [{ translateY: reduceMotion ? 0 : (1 - y) * REPLY_ENTRANCE_OFFSET }] };
    if (reduceMotion) return { opacity: opening ? 1 : y, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }] };
    const direction = I18nManager.isRTL ? 1 : -1;
    const distance = flight?.value ?? 1;
    return {
      opacity: opening || distance < 1 ? 1 : SEND.startOpacity + (1 - SEND.startOpacity) * y,
      transform: [
        { translateX: direction * (1 - progressX.value) * (opening ? Space.md : SEND.offsetX * distance) },
        { translateY: (1 - y) * (opening ? Space.lg : SEND.offsetY * distance) },
        { scale: SEND.startScale + (1 - SEND.startScale) * y },
      ],
    };
  }, [sent, opening, reduceMotion, flight]);

  return (
    <Animated.View ref={flight ? row : undefined} testID={testID} style={[sent ? (I18nManager.isRTL ? styles.originLeading : styles.originTrailing) : null, animatedStyle]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  // The bubble sits at the row's trailing edge, so it grows from its own corner.
  originTrailing: { transformOrigin: 'right bottom' },
  originLeading: { transformOrigin: 'left bottom' },
});
