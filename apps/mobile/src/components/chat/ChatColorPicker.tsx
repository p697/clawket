import React from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { Check } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useAppTheme } from '../../theme';
import { builtInAccents } from '../../theme/accents';
import { ControlSize, IconSize, Radius, Space } from '../../theme/tokens';
import type { AccentColorId } from '../../types';

const COLORS: ReadonlyArray<[AccentColorId, string]> = [
  ['mono', 'Monochrome'], ['iceBlue', 'Ice Blue'], ['jadeGreen', 'Jade Green'], ['oceanTeal', 'Ocean Teal'],
  ['sunsetOrange', 'Sunset Orange'], ['rosePink', 'Rose Pink'], ['royalPurple', 'Royal Purple'],
];

// A narrow pane can wrap whole groups, keeping the last option with its neighbors.
const ROWS = [COLORS.slice(0, 4), COLORS.slice(4)];

export function ChatColorPicker({ value, onChange }: { value: AccentColorId; onChange: (value: AccentColorId) => void }) {
  const { theme } = useAppTheme();
  const { t } = useTranslation('config');
  return (
    <View style={styles.colors} accessibilityRole="radiogroup" accessibilityLabel={t('Color')}>
      {ROWS.map(row => (
        <View key={row[0][0]} style={[styles.row, { flexGrow: row.length }]}>
          {row.map(([id, label]) => (
            <Pressable key={id} testID={`chat-theme-color-${id}`}
              accessibilityRole="radio" accessibilityLabel={t(label)} accessibilityState={{ checked: value === id }}
              onPress={() => onChange(id)} style={({ pressed }) => [styles.target, pressed && styles.pressed]}>
              <View style={[styles.swatch, { backgroundColor: builtInAccents[id][theme.scheme].accent500 }]}>
                {value === id ? <Check size={IconSize.sm} color={theme.colors.canvas} strokeWidth={2} /> : null}
              </View>
            </Pressable>
          ))}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  colors: {
    flexDirection: 'row', flexWrap: 'wrap', rowGap: Space.sm, maxWidth: ControlSize.settingsRowComfortable * COLORS.length,
  },
  row: { flexDirection: 'row', justifyContent: 'space-around' },
  target: { width: ControlSize.floatingButton, height: ControlSize.floatingButton, alignItems: 'center', justifyContent: 'center' },
  swatch: { width: ControlSize.pill, height: ControlSize.pill, borderRadius: Radius.full, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.72 },
});
