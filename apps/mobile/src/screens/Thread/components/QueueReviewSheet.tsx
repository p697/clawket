import React, { useRef, useState } from 'react';
import { StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { isImageAttachmentMimeType } from '@clawket/agent-protocol';
import { useTranslation } from 'react-i18next';
import { Sheet } from '../../../components/ui/Sheet';
import { Button } from '../../../components/ui/Button';
import type { QueueReview } from '../../../chat/useQueueReview';
import { useAppTheme } from '../../../theme';
import { FontSize, LineHeight, Radius, Space } from '../../../theme/tokens';

const heights = ['64%', '88%'];
const expanded = ['88%'];

export function QueueReviewSheet({ review }: { review: QueueReview }) {
  const { t } = useTranslation(['chat', 'common']);
  const { theme: { colors } } = useAppTheme();
  const { height, width, fontScale } = useWindowDimensions();
  const compact = width < 360 || height < 680 || fontScale > 1.2;
  const [visible, setVisible] = useState(true);
  const decision = useRef<(() => void) | null>(null);
  const choose = (action: () => void) => {
    if (decision.current) return;
    decision.current = action;
    setVisible(false);
  };
  const cancel = () => choose(review.cancel);
  const afterClose = () => {
    const action = decision.current;
    decision.current = null;
    action?.();
  };
  return <Sheet testID="queue-resume" title={t('Send together?')} visible={visible} onAfterClose={afterClose}
    onClose={cancel} closeAccessibilityLabel={t('Close', { ns: 'common' })} snapPoints={compact ? expanded : heights}
    footer={<View style={styles.actions}>
      <Button testID="queue-resume-cancel" style={styles.cancel} variant="secondary" multiline label={t('Cancel', { ns: 'common' })} onPress={cancel} />
      <Button testID="queue-resume-confirm" style={styles.confirm} multiline
        label={t('Send all ({{total}})', { total: review.rows.length })} onPress={() => choose(review.confirm)} />
    </View>}>
    <BottomSheetScrollView contentContainerStyle={styles.body}>
      <Text style={[styles.help, { color: colors.inkSecondary }]}>{t('Paused messages and their attachments will also be sent, in this order.')}</Text>
      {review.rows.map(({ text, images, paused }, index) => {
        const label = [index + 1, paused ? t('Not sent') : t('Draft')].join(' · ');
        const files = [
          images.length > 1 ? t('{{count}} attachments', { count: images.length }) : '',
          ...images.map(file => file.fileName?.split(/[\\/]/).at(-1)?.trim()
            || (isImageAttachmentMimeType(file.mimeType) ? t('Photo') : t('File'))),
        ].filter(Boolean).join('\n');
        return <View key={index} accessible testID={'queue-resume-row-' + index}
          accessibilityLabel={[label, text, files].filter(Boolean).join('\n')}
          style={[styles.row, { backgroundColor: colors.surface }]}>
          <Text style={[styles.caption, { color: colors.inkSecondary }]}>{label}</Text>
          {text ? <Text style={[styles.message, { color: colors.ink }]}>{text}</Text> : null}
          {files ? <Text style={[styles.help, { color: colors.inkSecondary }]}>{files}</Text> : null}
        </View>;
      })}
    </BottomSheetScrollView>
  </Sheet>;
}

const styles = StyleSheet.create({
  body: { gap: Space.md, paddingHorizontal: Space.lg, paddingBottom: Space.xl },
  row: { gap: Space.xs, padding: Space.md, borderRadius: Radius.card },
  message: { fontSize: FontSize.body, lineHeight: LineHeight.body },
  help: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  caption: { fontSize: FontSize.caption, lineHeight: LineHeight.caption },
  actions: { flexDirection: 'row', gap: Space.sm, paddingHorizontal: Space.lg, paddingVertical: Space.md },
  cancel: { flex: 1 },
  confirm: { flex: 1.7 },
});
