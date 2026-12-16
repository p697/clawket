import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Platform, StyleSheet, Text, View, useWindowDimensions, type TextInput } from 'react-native';
import Reanimated from 'react-native-reanimated';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSetupInsets } from './useSetupInsets';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Banner } from '../../components/ui/Banner';
import { FormTextInput } from '../../components/ui/FormTextInput';
import { FlowHeader, PageIntro, FormStep, CommandBlock } from '../../components/ui/SetupPrimitives';
import { SegmentedTabs } from '../../components/ui/SegmentedTabs';
import { useKeyboardRevealScroll } from '../../components/ui/useKeyboardRevealScroll';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { isIPad } from '../../utils/platform';
import type { OpenClawDirectDraft } from '../../connection/pairing/openclaw-direct';

export type OpenClawDirectScreenProps = Readonly<{
  busy: boolean;
  error?: 'url' | 'credential' | 'unauthorized' | 'pairing_required' | 'network' | 'server';
  onBack: () => void;
  onDraftChanged?: (field: 'url' | 'credential') => void;
  onSubmit: (draft: OpenClawDirectDraft) => void;
  onCopyCommand: (command: string) => void;
}>;

export function OpenClawDirectScreen({ busy, error, onBack, onDraftChanged, onSubmit, onCopyCommand }: OpenClawDirectScreenProps) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const insets = useSetupInsets();
  const available = useWindowDimensions().height - insets.top - insets.bottom;
  const compact = available < 720;
  const tight = compact || available < insets.tightSpacingBelow;
  const reveal = useKeyboardRevealScroll({ clearance: Space.lg, enabled: !isIPad });
  const credentialRef = useRef<TextInput>(null);
  const [mode, setMode] = useState<OpenClawDirectDraft['mode']>('local');
  const [url, setUrl] = useState('');
  const [authMethod, setAuthMethod] = useState<OpenClawDirectDraft['authMethod']>('token');
  const [credential, setCredential] = useState('');
  // Keep the retry value in this form, outside the native password field
  // when iOS inspects the completed form. Real passwords keep AutoFill.
  const clearToken = Platform.OS === 'ios' && authMethod === 'token' && busy;
  useEffect(() => {
    if (busy) Keyboard.dismiss();
  }, [busy]);
  const submit = () => { if (!busy) onSubmit({ mode, url, authMethod, credential }); };
  const [help, setHelp] = useState(false);
  const messages = {
    url: t('Enter a valid Gateway address without credentials, query parameters or fragments.'),
    credential: t('Enter your Gateway token or password.'),
    unauthorized: t('Authentication failed. Check your Gateway token or password.'),
    pairing_required: t('Approve this device in OpenClaw on your computer, then connect again.'),
    network: t('Could not reach your Gateway. Check the address, network and Gateway listening settings, then try again.'),
    server: t('The Gateway could not complete the connection. Check OpenClaw on your computer, then try again.'),
  };
  return <View style={[styles.screen, insets.frame, { backgroundColor: colors.canvas }]}>
    <FlowHeader onBack={onBack} testID="direct-back" title={t('Advanced connection')} />
    <KeyboardAvoidingView style={styles.screen} enabled={!isIPad} behavior="padding">
      <Reanimated.ScrollView ref={reveal.scrollRef} testID="direct-scroll" automaticallyAdjustKeyboardInsets={isIPad}
        keyboardShouldPersistTaps="handled" keyboardDismissMode={isIPad ? 'on-drag' : 'interactive'}
        contentContainerStyle={[styles.content, tight && styles.compact, { paddingBottom: insets.scrollEnd }]}>
        <PageIntro title={t('Connect OpenClaw directly')}
          description={compact ? undefined : t('Use your own Gateway address and credentials.')} />
        <FormStep number="01" title={t('Connection type')}>
          <SegmentedTabs testID="direct-mode" size="sm" active={mode} tabs={[
            { key: 'local', label: t('Local network') }, { key: 'tailscale', label: t('Tailscale') }, { key: 'custom', label: t('Custom') },
          ]} onSwitch={(value) => { if (!busy) { onDraftChanged?.('url'); setMode(value); } }} />
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{mode === 'local'
            ? t('Connect your phone and computer to the same Wi-Fi network.') : mode === 'tailscale'
              ? t('Connect both devices to the same Tailscale network.')
              : t('Use a reachable ws:// or wss:// OpenClaw Gateway endpoint.')}</Text>
        </FormStep>
        <FormStep number="02" title={t('Gateway address')}>
          <FormTextInput testID="direct-url" accessibilityLabel={t('Gateway address')} value={url} onChangeText={(value) => {
            if (busy) return;
            onDraftChanged?.('url');
            setUrl(value);
          }}
            editable={!busy} autoCapitalize="none" autoCorrect={false} keyboardType="url" textContentType="URL"
            placeholder={mode === 'local' ? 'ws://192.168.1.10:18789' : mode === 'tailscale' ? 'ws://100.64.0.10:18789' : 'wss://gateway.example.com'}
            errorMessage={error === 'url' ? messages.url : undefined}
            returnKeyType="next" submitBehavior="submit"
            onSubmitEditing={() => { if (!busy) credentialRef.current?.focus(); }} onFocus={reveal.measureAnchor} />
        </FormStep>
        <FormStep number="03" title={t('Authentication')}>
          <SegmentedTabs testID="direct-auth" size="sm" active={authMethod} tabs={[
            { key: 'token', label: t('Token') }, { key: 'password', label: t('Password') },
          ]} onSwitch={(value) => { if (!busy) { onDraftChanged?.('credential'); setAuthMethod(value); setCredential(''); } }} />
          <FormTextInput ref={credentialRef} testID="direct-credential"
            accessibilityLabel={authMethod === 'token' ? t('Gateway token') : t('Gateway password')}
            autoComplete={authMethod === 'token' ? 'off' : 'current-password'}
            value={clearToken ? '' : credential} onChangeText={(value) => {
              if (busy) return;
              onDraftChanged?.('credential');
              setCredential(value);
            }} editable={!busy} secureTextEntry autoCapitalize="none" autoCorrect={false}
            placeholder={authMethod === 'token' ? t('Gateway token') : t('Gateway password')}
            errorMessage={error === 'credential' ? messages.credential : undefined}
            returnKeyType="go" submitBehavior="submit" onFocus={reveal.measureAnchor} onSubmitEditing={submit} />
          {error && error !== 'url' && error !== 'credential'
            ? <Banner testID="direct-error" tone="bad" message={messages[error]} /> : null}
          <View ref={reveal.anchorRef} collapsable={false} onLayout={reveal.measureAnchor}>
            <Button testID="direct-connect" label={busy ? t('Connecting…') : t('Connect')} loading={busy} showLoadingLabel multiline
              onPress={submit} />
          </View>
        </FormStep>
        <Button testID="direct-help" label={help ? t('Hide setup help') : t('How to set up your Gateway')} variant="text" onPress={() => setHelp(!help)} />
        {help ? <View style={styles.help}>
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('Open the configuration file shown here and copy gateway.auth.token or gateway.auth.password. The Gateway must listen on an address your phone can reach.')}</Text>
          <CommandBlock stacked command="openclaw config file" onCopy={() => onCopyCommand('openclaw config file')} />
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('For Tailscale, use the computer’s Tailscale IP with the Gateway port, or its HTTPS Serve address. Gateway authentication is still required.')}</Text>
          <Text style={[styles.hint, { color: colors.inkSecondary }]}>{t('For wss://, use a certificate trusted by your phone. Self-signed certificates are not accepted.')}</Text>
        </View> : null}
      </Reanimated.ScrollView>
    </KeyboardAvoidingView>
  </View>;
}
const styles = StyleSheet.create({
  screen: { flex: 1 }, content: { paddingHorizontal: Space.lg, gap: Space.xl },
  compact: { gap: Space.md },
  hint: { fontSize: FontSize.body, lineHeight: LineHeight.body }, help: { gap: Space.md },
});
