import React, { useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, StyleSheet, Text, View, type TextInput } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import * as Clipboard from 'expo-clipboard';
import { Button } from '../../components/ui/Button';
import { CompositionSafeTextInput } from '../../components/ui/CompositionSafeTextInput';
import { CodePasteButton } from '../../connection/pairing/CodePasteButton';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, HitSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { isIPad } from '../../utils/platform';
import { compactCode, readPairingCode, readPairingText, type PairingText } from './pairing-text';

const LENGTH = 6;
const CELL_HEIGHT = 56;

export type CodePanelNotice = Readonly<{
  message: string;
  action?: Readonly<{ label: string; onPress: () => void }>;
}>;

export type CodePanelHandle = Readonly<{
  /** Empties the cells and asks for another code. */
  retype: () => void;
}>;

/**
 * Six cells that send themselves. Typing the sixth character, pasting a code or pasting an assistant's
 * whole reply all start pairing; there is no Connect button to find. What went wrong is said right under
 * the cells in space that is always kept, so nothing on the page moves when it appears.
 */
export const CodePanel = React.forwardRef<CodePanelHandle, Readonly<{
  /** Hermes codes contain letters, so its cells open a full keyboard. */
  letters: boolean;
  busy: boolean;
  notice?: CodePanelNotice;
  autoFocus?: boolean;
  onText: (text: PairingText) => void;
  /** A pasted text held neither a link nor a code. */
  onNothingFound: () => void;
  /** The person started over; the last notice no longer applies. */
  onEdit: () => void;
  readClipboard: () => Promise<string>;
  onFocus?: () => void;
}>>(function CodePanel({ letters, busy, notice, autoFocus = false, onText, onNothingFound, onEdit, readClipboard, onFocus }, handle) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const input = useRef<TextInput>(null);
  const [code, setCode] = useState('');
  const [focused, setFocused] = useState(false);
  const failed = Boolean(notice) && !busy;

  useImperativeHandle(handle, () => ({
    retype: () => { setCode(''); input.current?.focus(); },
  }), []);

  const found = useCallback((text: PairingText) => {
    if (text.kind === 'code' && text.code.length === LENGTH) setCode(text.code);
    else setCode('');
    Keyboard.dismiss();
    onText(text);
  }, [onText]);

  const paste = useCallback(async (nativeText?: string) => {
    if (busy) return;
    const text = nativeText ?? await readClipboard().catch(() => '');
    if (!text.trim()) return;
    onEdit();
    const parsed = readPairingText(text);
    if (parsed) found(parsed);
    else { setCode(''); onNothingFound(); }
  }, [busy, found, onEdit, onNothingFound, readClipboard]);

  const change = (raw: string) => {
    if (busy) return;
    const typed = compactCode(raw);
    if (/^[A-Z0-9]*$/.test(typed)) {
      if (typed.length <= LENGTH) {
        if (notice) onEdit();
        setCode(typed);
        if (typed.length === LENGTH) found(readPairingCode(typed) ?? { kind: 'code', code: typed });
        return;
      }
      // The refused code is still in the cells: the next character begins the new one.
      if (typed.length === LENGTH + 1 && typed.startsWith(code)) {
        onEdit();
        setCode(typed.slice(LENGTH));
        return;
      }
    }
    void paste(raw);
  };

  // The digits-first keyboard of iOS switches to the person's own language, where letters compose instead of typing.
  const keyboardType = isIPad ? 'ascii-capable' : !letters ? 'number-pad' : Platform.OS === 'android' ? 'visible-password' : 'ascii-capable';
  return (
    <View style={styles.panel}>
      <View style={styles.label}>
        <Text style={[styles.labelText, { color: colors.inkSecondary }]}>{t('Pairing code')}</Text>
        <View style={Clipboard.isPasteButtonAvailable ? styles.systemPaste : styles.paste}>
          <CodePasteButton testID="onboarding-paste" label={t('Paste')} purpose="pairing" disabled={busy} onPaste={(text) => { void paste(text); }} />
        </View>
      </View>
      <Pressable accessible={false} onPress={() => input.current?.focus()} style={styles.cells}>
        <View style={styles.row} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          {Array.from({ length: LENGTH }, (_, index) => (
            <View key={index} testID={`onboarding-cell-${index}`}
              style={[styles.cell, index === LENGTH / 2 && styles.secondHalf, { backgroundColor: colors.surfaceFloating }]}>
              {code[index]
                ? <Text maxFontSizeMultiplier={1.4} style={[styles.digit, { color: failed ? colors.bad : colors.ink }]}>{code[index]}</Text>
                : focused && !busy && index === code.length ? <View style={[styles.caret, { backgroundColor: colors.ink }]} /> : null}
            </View>
          ))}
        </View>
        <CompositionSafeTextInput ref={input} testID="onboarding-pairing-code" value={code} onChangeText={change} editable={!busy}
          accessibilityLabel={t('Pairing code')} accessibilityHint={t('Six characters. Paste the whole reply if you like.')}
          autoFocus={autoFocus} autoComplete="one-time-code" textContentType="oneTimeCode" autoCapitalize="characters" autoCorrect={false}
          spellCheck={false} caretHidden selectionColor="transparent" keyboardType={keyboardType} underlineColorAndroid="transparent"
          onFocus={() => { setFocused(true); onFocus?.(); }} onBlur={() => setFocused(false)} style={styles.input} />
      </Pressable>
      <View testID="onboarding-notice" accessibilityLiveRegion="polite" style={styles.notice}>
        {failed && notice ? (
          <Animated.View key={notice.message} entering={FadeIn.duration(Motion.duration.normal)} style={styles.noticeRow}>
            <Text testID="onboarding-notice-message" accessibilityRole="alert" style={[styles.noticeText, { color: colors.bad }]}>{notice.message}</Text>
            {notice.action ? <Button testID="onboarding-notice-action" size="sm" variant="ghost" multiline style={styles.noticeAction} textStyle={styles.noticeActionText}
              label={notice.action.label} onPress={notice.action.onPress} /> : null}
          </Animated.View>
        ) : null}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  panel: { paddingTop: Space.md },
  label: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: HitSize.md },
  labelText: { flexShrink: 1, fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  // The label, or the glyph of the system's own paste button, ends where the last cell ends.
  paste: { marginEnd: -Space.lg },
  systemPaste: { marginEnd: -Space.md },
  cells: { minHeight: CELL_HEIGHT },
  // A code reads left to right in every language.
  row: { direction: 'ltr', flexDirection: 'row', gap: Space.sm },
  cell: { flex: 1, minHeight: CELL_HEIGHT, borderRadius: Radius.card, alignItems: 'center', justifyContent: 'center' },
  secondHalf: { marginLeft: Space.sm },
  digit: { fontSize: FontSize.title, lineHeight: LineHeight.title, fontWeight: FontWeight.semibold, fontVariant: ['tabular-nums'] },
  caret: { width: 2, height: 24, borderRadius: Radius.full },
  // Lies over the cells, which show the value; the field keeps paste and autofill. Android draws a
  // transparent text color as black, and iOS stops touches at zero opacity.
  input: { ...StyleSheet.absoluteFill, opacity: 0.02, textAlign: 'center', fontSize: FontSize.title, padding: 0 },
  notice: { minHeight: HitSize.md + Space.sm, justifyContent: 'center', paddingTop: Space.sm },
  noticeRow: { flexDirection: 'row', alignItems: 'center', gap: Space.xs },
  noticeText: { flex: 1, fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  noticeAction: { minHeight: HitSize.md, maxWidth: '50%', marginEnd: -Space.md },
  noticeActionText: { fontSize: FontSize.secondary },
});
