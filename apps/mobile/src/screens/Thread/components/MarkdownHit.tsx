import React, { useRef, useState } from 'react';
import { StyleSheet, View, useWindowDimensions } from 'react-native';
import { EnrichedMarkdownText } from 'react-native-enriched-markdown';
import {
  CHAT_MARKDOWN_BREAK_STRATEGY,
  type createChatMarkdownStyle,
  getChatMarkdownFlavor,
} from '../../../components/chat/chatMarkdown';
import { Radius, Space } from '../../../theme/tokens';

type Props = Readonly<{
  markdown: string;
  end: number;
  markdownStyle: ReturnType<typeof createChatMarkdownStyle>;
  onPosition: (top: number) => void;
}>;

// The native renderer exposes no text ranges. Measure just the selected prefix
// at its actual width and font scale. The original parser, selection and copied
// Markdown stay untouched. The measurement is never a list row or a touch target.
export function MarkdownHit({ markdown, end, markdownStyle, onPosition }: Props): React.JSX.Element {
  const { fontScale } = useWindowDimensions();
  const [top, setTop] = useState<number>();
  const active = useRef(false);
  React.useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const { color, lineHeight } = markdownStyle.paragraph;
  const height = Math.ceil(lineHeight * fontScale);
  // Never load a remote image for an invisible measurement. A local placeholder
  // reserves the same fixed box. Treat reference or incomplete images as text.
  const prefix = top === undefined ? markdown.slice(0, end)
    .replace(/!\[[^[\]\n]*\]\([^()\n]*\)|!\[/g, token => token === '![' ? '!\\[' : '![](#)') : '';
  const position = end ? top : 0;
  return (
    <View pointerEvents="none" accessible={false} accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      {position === undefined ? (
        <View testID="thread-find-measure" style={styles.measure}
          onLayout={({ nativeEvent }) => {
            const bottom = nativeEvent.layout.height;
            if (!active.current || !(bottom > 0)) return;
            const y = Math.max(0, bottom - height);
            setTop(y);
            onPosition(y);
          }}>
          <EnrichedMarkdownText markdown={prefix} markdownStyle={markdownStyle}
            flavor={getChatMarkdownFlavor()} selectable={false} textBreakStrategy={CHAT_MARKDOWN_BREAK_STRATEGY} />
        </View>
      ) : (
        <View testID="thread-find-line" style={[styles.line, { top: position, height }]}>
          <View style={[StyleSheet.absoluteFill, styles.shade, { backgroundColor: color }]} />
          <View style={[styles.marker, { backgroundColor: color }]} />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  measure: { position: 'absolute', top: 0, left: 0, right: 0, opacity: 0 },
  line: { position: 'absolute', left: -Space.xs, right: -Space.xs },
  shade: { opacity: 0.12, borderRadius: Radius.bubbleJoined },
  marker: { position: 'absolute', start: -Space.xs, top: 0, bottom: 0, width: Space.xs, borderRadius: Radius.full },
});
