import React from 'react';
import { StyleSheet } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { ClipboardPaste } from 'lucide-react-native';
import { Button } from '../../components/ui/Button';
import { useAppTheme } from '../../theme';
import { ControlSize, HitSize } from '../../theme/tokens';

type Props = {
  testID: string;
  label: string;
  purpose: 'pairing' | 'desktop' | 'web';
  disabled?: boolean;
  // Only the ordinary button asks the caller to read the clipboard.
  onPaste: (nativeText?: string) => void;
};

export function CodePasteButton({ testID, label, purpose, disabled, onPaste }: Props) {
  const {
    theme: { colors },
  } = useAppTheme();
  const compact = purpose !== 'web';
  if (!Clipboard.isPasteButtonAvailable) {
    return (
      <Button
        testID={testID}
        label={label}
        variant={compact ? 'text' : 'card'}
        icon={compact ? undefined : ClipboardPaste}
        disabled={disabled}
        onPress={() => onPaste()}
      />
    );
  }

  // UIPasteControl delivers the item the person chose. A second, programmatic
  // read can be denied on iOS or pick up a different item.
  return (
    <Clipboard.ClipboardPasteButton
      testID={testID}
      acceptedContentTypes={purpose === 'pairing' ? ['plain-text', 'url'] : ['plain-text']}
      displayMode={compact ? 'iconOnly' : 'iconAndLabel'}
      cornerStyle="capsule"
      backgroundColor={compact ? colors.surface : colors.surfaceFloating}
      foregroundColor={colors.ink}
      style={compact ? styles.compact : styles.full}
      pointerEvents={disabled ? 'none' : 'auto'}
      accessibilityElementsHidden={disabled}
      onPress={(item) => {
        if (!disabled && item?.type === 'text' && typeof item.text === 'string') onPaste(item.text);
      }}
    />
  );
}

const styles = StyleSheet.create({
  compact: { width: HitSize.md, height: HitSize.md },
  full: { width: '100%', height: ControlSize.floatingButton },
});
