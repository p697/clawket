import React from 'react';
import { StyleSheet, useWindowDimensions } from 'react-native';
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
  const { fontScale } = useWindowDimensions();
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
      // Beside the code cells it reads as a quiet glyph on the page, not as a seventh shape.
      backgroundColor={purpose === 'pairing' ? colors.canvasGrouped : compact ? colors.surface : colors.surfaceFloating}
      foregroundColor={purpose === 'pairing' ? colors.inkSecondary : colors.ink}
      // The system draws a blank blue block when its glyph, which follows the text size, does not fit.
      style={compact ? { width: HitSize.md * Math.max(1, fontScale), height: HitSize.md * Math.max(1, fontScale) } : styles.full}
      pointerEvents={disabled ? 'none' : 'auto'}
      accessibilityElementsHidden={disabled}
      onPress={(item) => {
        if (!disabled && item?.type === 'text' && typeof item.text === 'string') onPaste(item.text);
      }}
    />
  );
}

const styles = StyleSheet.create({
  full: { width: '100%', height: ControlSize.floatingButton },
});
