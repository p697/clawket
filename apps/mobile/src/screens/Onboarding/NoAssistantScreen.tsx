import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { MessageEntrance } from '../../components/chat/MessageEntrance';
import { Bubble, type BubbleRole } from '../../components/ui/Bubble';
import { Button } from '../../components/ui/Button';
import { PageIntro } from '../../components/ui/SetupPrimitives';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { SetupPage } from './SetupPage';

/** When each sample line arrives. The long pause is the point: it kept watching while nobody asked. */
const ARRIVES_MS = [500, 1_500, 3_600, 5_200, 6_200];

export const ASSISTANT_INSTALL_PAGES = {
  openclaw: 'https://docs.openclaw.ai/install',
  hermes: 'https://hermes-agent.nousresearch.com/docs/getting-started/installation',
} as const;

/**
 * For someone without an assistant: a short conversation that plays itself shows what they would get,
 * and the one action sends the official install pages to the computer. No command on a phone.
 */
export function NoAssistantScreen({ onShare, onBack }: Readonly<{ onShare: (text: string) => Promise<void>; onBack: () => void }>): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const lines: ReadonlyArray<Readonly<{ role: BubbleRole; text: string }>> = [
    { role: 'user', text: t('Watch my flight and tell me if it’s late.') },
    { role: 'assistant', text: t('On it.') },
    { role: 'assistant', text: t('It’s running 40 minutes late. You board at 3:20 PM now.') },
    { role: 'user', text: t('Then move my taxi too.') },
    { role: 'assistant', text: t('Done. It picks you up at 1:50 PM.') },
  ];
  const [arrived, setArrived] = useState(reducedMotion ? ARRIVES_MS.length : 0);
  useEffect(() => {
    if (reducedMotion) { setArrived(ARRIVES_MS.length); return undefined; }
    const timers = ARRIVES_MS.map((at, index) => setTimeout(() => setArrived(index + 1), at));
    return () => timers.forEach(clearTimeout);
  }, [reducedMotion]);
  return (
    <SetupPage testID="onboarding-no-assistant-page" onBack={onBack} pinFooter footer={<>
      <Text style={[styles.note, { color: colors.inkSecondary }]}>{t('Once it answers you there, come back and one message connects it.')}</Text>
      <Button testID="onboarding-share-install" size="lg" multiline style={styles.primary} label={t('Send the install guide to my computer')}
        onPress={() => { void onShare(t('Install an AI assistant on this computer. Pick one:\n\nOpenClaw: {{openclaw}}\nHermes: {{hermes}}\n\nOnce it answers you, open Clawket on your phone to connect it.', ASSISTANT_INSTALL_PAGES)); }} />
    </>}>
      <PageIntro title={t('An assistant lives on your computer. You talk to it from here.')} />
      {/* Every line keeps its place from the start, so the page never grows while it plays. */}
      <View testID="onboarding-sample-chat" accessible accessibilityRole="text" accessibilityLabel={[t('Sample conversation'), ...lines.map((line) => line.text)].join('. ')} style={styles.chat}>
        {lines.map((line, index) => {
          const joins = lines[index + 1]?.role === line.role;
          const bubble = <Bubble role={line.role} selectable={false} style={line.role === 'assistant' ? { backgroundColor: colors.surfaceFloating } : undefined}
            joinsNewer={joins} joinsOlder={lines[index - 1]?.role === line.role}>{line.text}</Bubble>;
          return (
            <View key={index} style={[line.role === 'user' ? styles.mine : styles.theirs, joins ? styles.joined : null]}>
              {index < arrived
                ? <MessageEntrance animationKey={`sample-${index}`} animate={!reducedMotion} motion="reply">{bubble}</MessageEntrance>
                : <View style={styles.unseen}>{bubble}</View>}
            </View>
          );
        })}
      </View>
    </SetupPage>
  );
}

const styles = StyleSheet.create({
  chat: { paddingVertical: Space.md },
  mine: { alignItems: 'flex-end', marginBottom: Space.md, paddingStart: Space.xxl },
  theirs: { alignItems: 'flex-start', marginBottom: Space.md, paddingEnd: Space.xxl },
  joined: { marginBottom: Space.xs },
  unseen: { opacity: 0 },
  note: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center', paddingBottom: Space.lg },
  primary: { alignSelf: 'stretch' },
});
