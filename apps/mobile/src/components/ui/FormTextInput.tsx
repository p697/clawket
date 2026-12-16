import React, { forwardRef, useMemo } from 'react';
import {
  type StyleProp,
  Platform,
  StyleSheet,
  type TextInput,
  Text,
  type TextStyle,
  View,
  type ViewStyle,
} from 'react-native';
import { CircleAlert } from 'lucide-react-native';
import { useAppTheme } from '../../theme';
import {
  ControlSize,
  FontSize,
  IconSize,
  LineHeight,
  Radius,
  Space,
  createSurfaceStyle,
} from '../../theme/tokens';
import { CompositionSafeTextInput } from './CompositionSafeTextInput';
import { CompositionSafeBottomSheetTextInput, type CompositionSafeBottomSheetTextInputProps } from './CompositionSafeBottomSheetTextInput';

type Props = Omit<CompositionSafeBottomSheetTextInputProps, 'style'> & {
  bottomSheet?: boolean;
  containerStyle?: StyleProp<ViewStyle>;
  inputStyle?: StyleProp<TextStyle>;
  invalid?: boolean;
  errorMessage?: string;
  minHeight?: number;
  surface?: 'raised' | 'sunken' | 'quiet';
  trailing?: React.ReactNode;
};

export const FormTextInput = forwardRef<TextInput, Props>(function FormTextInput(
  {
    bottomSheet = false,
    nativeSheetEditing,
    containerStyle,
    inputStyle,
    invalid = false,
    errorMessage,
    minHeight,
    multiline = false,
    placeholderTextColor,
    surface = 'quiet',
    trailing,
    ...rest
  },
  ref,
) {
  const { theme } = useAppTheme();
  const styles = useMemo(
    () => createStyles(theme.colors, theme.scheme),
    [theme.colors, theme.scheme],
  );
  const Input = bottomSheet ? CompositionSafeBottomSheetTextInput : CompositionSafeTextInput;
  const field = (
    <View style={[
      styles.field,
      surface === 'quiet' ? styles.quiet : surface === 'sunken' ? styles.sunken : styles.raised,
      invalid && !errorMessage ? styles.invalid : null,
      trailing ? styles.withTrailing : null,
      containerStyle,
    ]}>
      <Input
        ref={ref}
        {...rest}
        {...(bottomSheet && nativeSheetEditing ? { nativeSheetEditing } : {})}
        accessibilityHint={errorMessage ?? rest.accessibilityHint}
        multiline={multiline}
        placeholderTextColor={placeholderTextColor ?? theme.colors.inkTertiary}
        textAlignVertical={multiline ? 'top' : undefined}
        style={[
          styles.input,
          trailing ? styles.trailingInput : null,
          multiline ? styles.multiline : styles.singleLine,
          minHeight === undefined ? null : { minHeight },
          inputStyle,
        ]}
      />
      {trailing}
    </View>
  );
  // Changing a native field's parent during correction would drop focus,
  // the composition range and the rest of a fast paste or keystroke burst.
  return <>
    {field}
    {errorMessage ? <View accessibilityRole="alert" style={styles.error}>
      <CircleAlert size={IconSize.sm} color={theme.colors.bad} />
      <Text style={[styles.errorText, { color: theme.colors.inkSecondary }]}>{errorMessage}</Text>
    </View> : null}
  </>;
});

function createStyles(
  colors: ReturnType<typeof useAppTheme>['theme']['colors'],
  scheme: ReturnType<typeof useAppTheme>['theme']['scheme'],
) {
  return StyleSheet.create({
    error: { flexDirection: 'row', alignItems: 'center', gap: Space.sm, paddingHorizontal: Space.xs },
    errorText: { flex: 1, fontSize: FontSize.caption, lineHeight: LineHeight.caption },
    field: { borderRadius: Radius.settingsGroup, overflow: 'hidden' },
    withTrailing: { flexDirection: 'row', alignItems: 'center', paddingEnd: Space.sm },
    trailingInput: { flex: 1, minWidth: 0 },
    quiet: { backgroundColor: colors.surface },
    raised: { ...createSurfaceStyle(colors, scheme, 'raised') },
    sunken: {
      backgroundColor: colors.canvasGrouped,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: colors.line,
    },
    invalid: { borderColor: colors.bad },
    input: {
      color: colors.ink,
      fontSize: FontSize.secondary,
      paddingHorizontal: Space.md,
    },
    // UITextField centers its natural font metrics; a forced paragraph line height
    // adds baseline slack on iOS. Keep explicit leading only for multiline/Android.
    singleLine: {
      minHeight: ControlSize.floatingButton,
      paddingVertical: 0,
      ...(Platform.OS === 'ios' ? {} : { lineHeight: LineHeight.secondary }),
    },
    multiline: { minHeight: 120, paddingVertical: Space.md, lineHeight: LineHeight.secondary },
  });
}
