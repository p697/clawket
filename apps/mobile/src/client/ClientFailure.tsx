import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';

import { Button } from '../components/ui/Button';
import { Companion } from '../components/ui/Companion';
import { useAppTheme } from '../theme';
import { FontSize, LineHeight, Space } from '../theme/tokens';

/** Only computers are linked, and their page cannot start. */
export function ClientFailure({ onRetry }: { onRetry: () => void }): React.JSX.Element {
  const { t } = useTranslation('common');
  const { theme: { colors } } = useAppTheme();
  return (
    <View testID="client-failure" style={[styles.page, { backgroundColor: colors.canvasGrouped }]}>
      <Companion pose="error" />
      <Text style={[styles.text, { color: colors.inkSecondary }]}>
        {t('The chats on your computers can’t open right now. Try again in a moment.')}
      </Text>
      <Button testID="client-retry" label={t('Retry')} onPress={onRetry} />
    </View>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: Space.xl, padding: Space.xxl },
  text: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center' },
});
