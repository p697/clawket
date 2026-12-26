import { useWorkspaceLayout } from '../../navigation/workspace-context';
import React, { Fragment, useEffect, useState } from 'react';
import { BackHandler, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check, Circle, CircleCheck, Globe, Monitor, ScanLine } from 'lucide-react-native';
import { getGatewayBackendDescriptor } from '@clawket/agent-protocol';
import { Banner } from '../../components/ui/Banner';
import { Button } from '../../components/ui/Button';
import { ConfirmationModal } from '../../components/ui/ConfirmationModal';
import { LoadingState } from '../../components/ui/LoadingState';
import { PlatformMark } from '../../components/ui/PlatformMark';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { ThemedSwitch } from '../../components/ui/ThemedSwitch';
import { CodePasteButton } from '../../connection/pairing/CodePasteButton';
import { QRScannerScreen } from '../../connection/pairing/QRScannerScreen';
import { useAppTheme } from '../../theme';
import { FontSize, FontWeight, IconSize, LineHeight, Space } from '../../theme/tokens';
import { useWebAccess } from '../../web-access/useWebAccess';
import { spokenComparisonDigits } from '../../web-access/comparison-digits';
import { AccountSettingsPageHeader } from '../AccountSettings/AccountSettingsPageHeader';

type Controller = ReturnType<typeof useWebAccess>;
type Review = Extract<Controller['page'], { kind: 'enroll' | 'allow' }>;
type Confirmation = { kind: 'forget' } | { kind: 'revoke'; id: string; code: string };

function Verify({ page, control }: { page: Review; control: Controller }) {
  const { t } = useTranslation('config');
  const {
    theme: { colors },
  } = useAppTheme();
  const { choices, write } = page.review;
  const [picks, select] = useState<number[]>(choices.length === 1 ? [0] : []);
  const [allowWrite, permit] = useState(false);
  const { working } = control;
  const code = page.kind === 'enroll' ? page.code : page.target.code;
  const machine = page.kind === 'enroll' ? page.review.machine : page.desk.machine;
  return (
    <>
      <View style={styles.verify}>
        <Text style={[styles.title, { color: colors.ink }]}>{machine}</Text>
        <Text
          testID="web-digits"
          accessibilityLabel={spokenComparisonDigits(code)}
          style={[styles.code, { color: colors.ink }]}
        >
          {code}
        </Text>
        <Text style={[styles.hint, styles.center, { color: colors.inkSecondary }]}>
          {t('Continue only if the digits match your own screen.')}
        </Text>
      </View>
      <SettingsGroup density="comfortable">
        {choices.map(({ title, backend }, index) => {
          const checked = picks.includes(index);
          const Mark = checked ? CircleCheck : Circle;
          const label = getGatewayBackendDescriptor(backend).label;
          return (
            <Fragment key={index}>
              {index ? <SettingsDivider inset="icon" /> : null}
              <SettingsRow
                testID={`web-choice-${index}`}
                title={title}
                subtitle={label}
                accessibilityLabel={label + ', ' + title}
                leading={<PlatformMark platform={backend} size={IconSize.lg} />}
                disabled={working}
                selected={page.kind === 'allow' ? checked : undefined}
                trailing={
                  page.kind === 'allow' ? (
                    <Mark color={checked ? colors.ink : colors.inkSecondary} size={IconSize.md} />
                  ) : undefined
                }
                onPress={
                  page.kind === 'allow'
                    ? () => {
                        select((current) =>
                          checked ? current.filter((n) => n !== index) : [...current, index],
                        );
                        permit(false);
                      }
                    : undefined
                }
              />
            </Fragment>
          );
        })}
      </SettingsGroup>
      <Text style={[styles.hint, { color: colors.inkSecondary }]}>
        {t('Shared chats include message history and tool results.')}
      </Text>
      {page.kind === 'allow' && write ? (
        <SettingsGroup density="comfortable">
          <SettingsRow
            title={t('Allow sending instructions')}
            trailing={
              <ThemedSwitch
                testID="web-allow-write"
                accessibilityLabel={t('Allow sending instructions')}
                value={allowWrite}
                disabled={working || !picks.length}
                onValueChange={permit}
              />
            }
          />
        </SettingsGroup>
      ) : (
        <Text style={[styles.label, { color: colors.ink }]}>
          {write ? t('This phone can grant permission to send instructions.') : t('Read only')}
        </Text>
      )}
      <Button
        testID="web-confirm"
        size="lg"
        multiline
        loading={working}
        disabled={working || (page.kind === 'allow' && !picks.length)}
        label={page.kind === 'enroll' ? t('Link for up to 12 hours') : t('Share for up to 30 minutes')}
        onPress={() => (page.kind === 'enroll' ? control.enroll() : control.allow(picks, allowWrite))}
      />
    </>
  );
}

function time(value: number) {
  return new Date(value).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function WebAccessScreen({ onBack }: { onBack: () => void }): React.JSX.Element {
  const { t } = useTranslation(['config', 'common']);
  const {
    theme: { colors },
  } = useAppTheme();
  const insets = useSafeAreaInsets();
  const framed = useWorkspaceLayout().paneWidth !== undefined;
  const focused = useIsFocused();
  const control = useWebAccess();
  const { page, home, working, devices, retire } = control;
  const [confirmation, ask] = useState<Confirmation>();
  // Opening the list needs SecureStore. Keep Back independent of a failed
  // keychain read so the person can leave without granting access or retrying.
  const backToSettings = page.kind === 'home' || (page.kind === 'error' && page.issue === 'storage');
  useEffect(() => {
    ask(undefined);
  }, [page]);
  useEffect(() => {
    if (!focused || backToSettings) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      home();
      return true;
    });
    return () => sub.remove();
  }, [backToSettings, focused, home]);

  if (page.kind === 'scan' && focused) {
    return <QRScannerScreen onWebCode={control.read} onCancel={home} />;
  }
  const close = () => {
    if (!backToSettings) return home();
    retire();
    onBack();
  };
  const setup = t('On your computer, open Devices & Access → Open on web → Link phone.');
  const issue =
    page.kind === 'error'
      ? {
          storage: t('Could not save this connection. Try again.'),
          clipboard: t('Copy the connection code again or scan the QR code.'),
          invalid: t('Scan a code from Clawket Desktop or web.clawket.ai. Link a computer first.'),
          permission: t(
            'Camera access is required to scan a pairing QR code. Enable Camera in Settings and try again.',
          ),
          full: t('You can link up to four computers. Remove one first.'),
          link: t('Check that Clawket is open on your computer and use a fresh code.'),
          uncertain: t('The connection was interrupted. Check access on your computer before trying again.'),
        }[page.issue]
      : undefined;
  return (
    <View testID="web-page" style={[styles.screen, { backgroundColor: colors.canvasGrouped }]}>
      <AccountSettingsPageHeader title={t('Clawket Web')} testID="web" onBack={close} />
      {page.kind === 'loading' ? (
        <LoadingState message={t('Connecting', { ns: 'common' })} />
      ) : (
        <ScrollView
          key={page.kind}
          contentContainerStyle={[
            styles.content,
            {
              paddingBottom: insets.bottom + Space.xl,
              paddingLeft: (framed ? 0 : insets.left) + Space.lg,
              paddingRight: (framed ? 0 : insets.right) + Space.lg,
            },
          ]}
        >
          {(page.kind === 'home' || page.kind === 'pick') && (
            <>
              {page.kind === 'home' && page.notice && (
                <Banner
                  testID="web-success"
                  icon={Check}
                  message={
                    page.notice === 'linked'
                      ? t('Connected', { ns: 'settings' })
                      : t('Removed', { ns: 'chat' })
                  }
                />
              )}
              {page.kind === 'home' && (
                <>
                  <View style={styles.verify}>
                    <Globe size={FontSize.display} color={colors.ink} />
                    <Text style={[styles.title, { color: colors.ink }]}>web.clawket.ai</Text>
                    <Text style={[styles.hint, styles.center, { color: colors.inkSecondary }]}>
                      {devices.length
                        ? t('Scan the code on the web or select a computer to manage access.')
                        : setup}
                    </Text>
                  </View>
                  <Button
                    testID="web-scan"
                    size="lg"
                    icon={ScanLine}
                    label={t('Scan to connect')}
                    multiline
                    onPress={() => void control.input('scan')}
                  />
                  <CodePasteButton
                    testID="web-paste"
                    purpose="web"
                    label={t('Paste')}
                    onPaste={(text) => void control.input('paste', text)}
                  />
                </>
              )}
              {page.kind === 'pick' && (
                <Text style={[styles.title, { color: colors.ink }]}>{t('Choose a computer')}</Text>
              )}
              {!!devices.length && (
                <SettingsGroup density="comfortable">
                  {devices.map((desk, index) => (
                    <Fragment key={index}>
                      {index ? <SettingsDivider inset="icon" /> : null}
                      <SettingsRow
                        testID={`web-computer-${index}`}
                        title={desk.machine}
                        subtitle={desk.code + ' · ' + t('Until {{time}}', { time: time(desk.expires) })}
                        leading={<Monitor size={IconSize.md} color={colors.ink} />}
                        showChevron
                        onPress={() =>
                          control.connect({ desk, target: page.kind === 'pick' ? page.target : undefined })
                        }
                      />
                    </Fragment>
                  ))}
                </SettingsGroup>
              )}
            </>
          )}
          {page.kind === 'error' && (
            <>
              <Banner message={issue!} tone="warn" testID="web-problem" />
              {page.issue === 'permission' && (
                <Button
                  variant="card"
                  label={t('Open Settings', { ns: 'common' })}
                  onPress={() => {
                    void Linking.openSettings().catch(() => {});
                  }}
                />
              )}
              <Button label={t('Try Again', { ns: 'common' })} onPress={home} />
              {page.desk && (
                <Button
                  variant="ghost"
                  testID="web-forget"
                  label={t('Remove connection')}
                  onPress={() => ask({ kind: 'forget' })}
                />
              )}
            </>
          )}
          {(page.kind === 'enroll' || page.kind === 'allow') && <Verify page={page} control={control} />}
          {page.kind === 'manage' && (
            <>
              <View style={styles.verify}>
                <Text style={[styles.title, { color: colors.ink }]}>{page.desk.machine}</Text>
                <Text style={[styles.hint, { color: colors.inkSecondary }]}>
                  {t('Until {{time}}', { time: time(page.desk.expires) })}
                </Text>
              </View>
              {page.review.visits.length ? (
                page.review.visits.map((visit, index) => (
                  <SettingsGroup key={visit.id} density="comfortable">
                    <SettingsRow
                      title={visit.code}
                      leading={<Globe size={IconSize.md} color={colors.ink} />}
                      subtitle={t('Until {{time}}', { time: time(visit.expires) })}
                      value={visit.write ? t('Allow sending instructions') : t('Read only')}
                    />
                    <SettingsDivider inset="icon" />
                    <SettingsRow
                      testID={`web-revoke-${index}`}
                      title={t('End access')}
                      destructive
                      disabled={working}
                      onPress={() => ask({ kind: 'revoke', id: visit.id, code: visit.code })}
                    />
                  </SettingsGroup>
                ))
              ) : (
                <Text style={[styles.hint, styles.center, { color: colors.inkSecondary }]}>
                  {t('No active web sessions from this phone.')}
                </Text>
              )}
              <Button
                variant="card"
                label={t('Refresh', { ns: 'common' })}
                disabled={working}
                loading={working}
                onPress={() => control.refresh()}
              />
              <Button
                variant="ghost"
                testID="web-forget"
                disabled={working}
                label={t('Remove connection')}
                onPress={() => ask({ kind: 'forget' })}
              />
            </>
          )}
        </ScrollView>
      )}
      {!!confirmation && (page.kind === 'manage' || page.kind === 'error') && (
        <ConfirmationModal
          testID="web-remove"
          visible
          destructive
          title={confirmation.kind === 'revoke' ? t('End access') : t('Remove connection')}
          message={
            confirmation.kind === 'revoke'
              ? t('Disconnect browser {{code}}?', { code: confirmation.code })
              : page.kind === 'manage'
                ? t('Unlink this computer and end web access granted by this phone?')
                : t('Remove only from this phone? End active web sessions on the computer.')
          }
          cancelLabel={t('Cancel', { ns: 'common' })}
          confirmLabel={confirmation.kind === 'revoke' ? t('End access') : t('Remove', { ns: 'common' })}
          onClose={() => ask(undefined)}
          onConfirm={() => {
            ask(undefined);
            if (confirmation.kind === 'revoke') control.refresh(confirmation.id);
            else control.unlink();
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  content: { paddingTop: Space.lg, gap: Space.lg },
  verify: { alignItems: 'center', gap: Space.sm, paddingVertical: Space.lg, paddingHorizontal: Space.md },
  title: {
    fontSize: FontSize.body,
    lineHeight: LineHeight.body,
    fontWeight: FontWeight.semibold,
    textAlign: 'center',
  },
  code: {
    fontSize: FontSize.display,
    lineHeight: LineHeight.display,
    fontWeight: FontWeight.semibold,
    fontVariant: ['tabular-nums'],
    letterSpacing: Space.xs,
    writingDirection: 'ltr',
  },
  label: { fontSize: FontSize.body, lineHeight: LineHeight.body },
  hint: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  center: { textAlign: 'center' },
});
