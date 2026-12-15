import React, { useLayoutEffect, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { conversationStarters } from '../../../chat/conversation-starters';
import { ServicePill } from '../../../components/chat/ServicePill';
import { Button } from '../../../components/ui/Button';
import { Companion } from '../../../components/ui/Companion';
import { ControlSize, Motion, Space } from '../../../theme/tokens';

const enter = FadeIn.duration(Motion.duration.fast);

type Props = {
  fallback: string;
  wallpaper: boolean;
  onChoose: (text: string) => void;
};

/** Lives above the empty list. Leave the list and composer mounted throughout. */
export function ThreadStarters({ fallback, wallpaper, onChoose }: Props) {
  const { t } = useTranslation('chat');
  const { hint, messages } = conversationStarters(t);
  const reducedMotion = useReducedMotion();
  // Measure the actual pane and wrapped labels, including Dynamic Type. Neither
  // a narrow split view nor a short window should leave a partly tappable row.
  const [room, setRoom] = useState<number>();
  const [height, setHeight] = useState(0);
  const fits = room === undefined || height <= room;
  const active = useRef(false);
  useLayoutEffect(() => {
    active.current = fits;
    return () => { active.current = false; };
  }, [fits]);
  return (
    <Animated.View testID="thread-starter-space" pointerEvents="box-none" style={styles.space}
      entering={reducedMotion ? undefined : enter}
      onLayout={event => setRoom(event.nativeEvent.layout.height)}>
      <View testID="thread-starter-content" pointerEvents={fits ? 'box-none' : 'none'}
        accessibilityElementsHidden={!fits} importantForAccessibility={fits ? 'auto' : 'no-hide-descendants'}
        onLayout={event => setHeight(event.nativeEvent.layout.height)}
        style={[styles.content, !fits && styles.hidden]}>
        {!wallpaper && <Companion size={ControlSize.settingsRowComfortable} pose="curious" />}
        <ServicePill label={hint} numberOfLines={3} />
        <View pointerEvents="box-none" style={styles.actions}>
          {messages.map((text, index) => (
            <Button key={text} label={text} testID={`thread-starter-${index}`} accessibilityHint={hint}
              multiline variant={wallpaper ? 'card' : 'secondary'} style={styles.prompt}
              onPress={() => { if (active.current) onChoose(text); }} />
          ))}
        </View>
      </View>
      {!fits && <View pointerEvents="none" style={styles.fallback}>
        <ServicePill label={fallback} numberOfLines={3} />
      </View>}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  space: { flex: 1, justifyContent: 'center', overflow: 'hidden' },
  content: { alignItems: 'center', gap: Space.md, paddingVertical: Space.lg },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Space.sm, justifyContent: 'center' },
  prompt: { maxWidth: '100%' },
  hidden: { opacity: 0 },
  fallback: { ...StyleSheet.absoluteFill, justifyContent: 'center' },
});
