import React, { useLayoutEffect, useRef, useState } from 'react';
import { Keyboard } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { FormTextInput } from '../../components/ui/FormTextInput';
import { CodePasteButton } from '../../connection/pairing/CodePasteButton';
import { ControlSize } from '../../theme/tokens';
import { desktopKey } from '../../web-access/desktop-ticket';

type Props = {
  disabled: boolean;
  readClipboard?: () => Promise<string>;
  onFocus: () => void;
  onSubmit: (key: string) => void;
};

/** The computer ticket is a secret. A clipboard item must never open a link or submit itself. */
export function DesktopCode({ disabled, readClipboard, onFocus, onSubmit }: Props) {
  const { t } = useTranslation('config');
  const [value, setValue] = useState('');
  const [invalid, setInvalid] = useState<'comparison' | 'ticket'>();
  const revision = useRef(0);
  // Opening the platform picker or leaving this field also retires a pending clipboard read.
  useLayoutEffect(() => () => { revision.current += 1; }, [disabled]);

  const key = desktopKey(value);
  const change = (text: string, pasted = false) => {
    revision.current += 1;
    const comparison = /^\d{6}$/.test(text.replace(/\s/g, ''));
    const rejected = pasted && !desktopKey(text);
    setInvalid(comparison ? 'comparison' : rejected ? 'ticket' : undefined);
    setValue(rejected ? '' : text.trim());
  };
  const paste = async (nativeText?: string) => {
    if (disabled) return;
    // Even a denied read must not leave a previous ticket enabled under Connect.
    change('');
    const request = revision.current;
    try {
      const text = nativeText ?? await readClipboard?.();
      if (revision.current === request) change(text ?? '', true);
    } catch {
      if (revision.current === request) change('', true);
    }
  };
  const validate = () => {
    if (!disabled && value && !key && !invalid) setInvalid('ticket');
  };
  const submit = () => {
    if (disabled || !key) return validate();
    change('');
    Keyboard.dismiss();
    onSubmit(key);
  };
  return <>
    <FormTextInput testID="onboarding-desktop-code" value={value} onChangeText={change}
      accessibilityLabel={t('Full computer pairing code') + ' · CKD1'} placeholder="CKD1-…" autoCapitalize="characters"
      accessibilityHint={t('Copy the full code starting with CKD1- on your computer and paste it here within 90 seconds.')}
      maxLength={64} autoCorrect={false} autoComplete="off" surface="quiet" secureTextEntry editable={!disabled}
      onFocus={onFocus} onBlur={validate} returnKeyType="go" onSubmitEditing={submit}
      minHeight={ControlSize.settingsRow}
      errorMessage={invalid === 'comparison' ? t('The six digits are for comparison only.')
        : invalid ? t('Copy the connection code again or scan the QR code.') : undefined}
      trailing={readClipboard ? (
        <CodePasteButton testID="onboarding-desktop-paste" label={t('Paste')} purpose="desktop"
          disabled={disabled} onPaste={paste} />
      ) : undefined} />
    <Button testID="onboarding-desktop-submit" label={t('Connect')} variant="neutral" size="lg"
      disabled={disabled || !key} onPress={submit} />
  </>;
}
