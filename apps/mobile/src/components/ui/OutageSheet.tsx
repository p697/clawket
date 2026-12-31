import React, { useRef } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { Sheet } from './Sheet';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';

/** What to do about an outage: the steps in order, and one button. */
export function OutageSheet({ visible, title, detail, steps, canWrite = false, onRetry, onClose, testID = 'outage-sheet' }: Readonly<{
  visible: boolean;
  title: string;
  /** The full sentence, when it says more than the title. */
  detail?: string;
  steps: ReadonlyArray<string>;
  /** Messages written now wait on this phone and leave by themselves. */
  canWrite?: boolean;
  onRetry: () => void;
  onClose: () => void;
  testID?: string;
}>): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  const retry = useRef(false);
  const numbered = steps.length > 1;
  return (
    <Sheet visible={visible} title={title} onClose={onClose} testID={testID}
      closeAccessibilityLabel={t('Close', { ns: 'common' })} contentStyle={styles.body}
      onAfterClose={() => { if (!retry.current) return; retry.current = false; onRetry(); }}>
      {detail ? <Text style={[styles.note, { color: colors.inkSecondary }]}>{detail}</Text> : null}
      <View style={styles.steps}>
        {steps.map((step, index) => (
          <View key={step} style={styles.step}>
            {numbered ? <Text accessible={false} style={[styles.number, { color: colors.inkTertiary }]}>{index + 1}</Text> : null}
            <Text style={[styles.text, { color: colors.ink }]}>{step}</Text>
          </View>
        ))}
      </View>
      {canWrite ? <Text style={[styles.note, { color: colors.inkSecondary }]}>
        {t('You can keep writing. Messages are sent as soon as it is back.', { ns: 'common' })}
      </Text> : null}
      <Button testID={`${testID}-retry`} label={t('Reconnect', { ns: 'common' })} size="lg" multiline style={styles.action}
        onPress={() => { retry.current = true; onClose(); }} />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: Space.xl, gap: Space.lg },
  steps: { gap: Space.md },
  step: { flexDirection: 'row', alignItems: 'flex-start', gap: Space.md },
  number: { fontSize: FontSize.body, lineHeight: LineHeight.body, fontVariant: ['tabular-nums'] },
  text: { flex: 1, fontSize: FontSize.body, lineHeight: LineHeight.body },
  note: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  action: { marginTop: Space.sm },
});
