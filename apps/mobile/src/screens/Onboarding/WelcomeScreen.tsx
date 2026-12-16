import React from 'react';
import { BackHandler, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeIn, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaFrame } from 'react-native-safe-area-context';
import { ArrowUp, ArrowUpRight, Settings, X } from 'lucide-react-native';
import { useTranslation } from 'react-i18next';
import { useSetupInsets } from './useSetupInsets';
import { useAppTheme } from '../../theme';
import { ControlSize, FontSize, FontWeight, IconSize, LineHeight, Motion, Radius, Space } from '../../theme/tokens';
import { Companion } from '../../components/ui/Companion';
import { Bubble } from '../../components/ui/Bubble';
import { MessageEntrance } from '../../components/chat/MessageEntrance';
import { Button } from '../../components/ui/Button';
import { FloatingButton } from '../../components/ui/FloatingButton';
import { PlatformDisc, type PlatformKind } from '../../components/ui/PlatformMark';
import { CLAWKET_GITHUB_REPO_URL } from '../../config/app-links';
import { analyticsEvents } from '../../services/analytics/events';
import { openExternalUrl } from '../../utils/openExternalUrl';
import { BreezeArtwork, type BreezeArtworkHandle } from './BreezeArtwork';
import { sampleTask } from './sample-task';

type Props = {
  onConnect: () => void;
  onGuides?: () => void;
  onClose?: () => void;
  onSettings?: () => void;
};

const DEMO_AGENT = { platform: 'codex', name: 'Codex' } as const;

/**
 * The agent products a new user can pair, in the backend chooser's order (owner decision
 * 2026-09-26). Brand names stay untranslated; the local-model server is not a product to list.
 */
export const WELCOME_AGENTS: ReadonlyArray<Readonly<{ platform: PlatformKind; name: string }>> = [
  { platform: 'openclaw', name: 'OpenClaw' },
  { platform: 'hermes', name: 'Hermes' },
  DEMO_AGENT,
  { platform: 'claude-code', name: 'Claude Code' },
  { platform: 'pi', name: 'Pi' },
  { platform: 'deepseek-harness', name: 'DeepSeek Harness' },
];

/**
 * Stacked official marks: large enough to recognise at a glance, overlapping like a group of faces.
 * Each mark paints over its left neighbour in document order (Android ignores sibling zIndex here).
 */
const MARK_SIZE = 40;
/** Canvas ring cut around each disc so an overlapped neighbour reads as a separate face. */
const MARK_RING = 3;
const MARK_OVERLAP = Space.sm;
/** Share of the circle a bare mark spans, matching an Agent's product face on the roster. */
const MARK_GLYPH = 0.54;

const AGENT_NAMES = WELCOME_AGENTS.map((agent) => agent.name).join(' · ');
// Measure the available pane, not the device. iPad multitasking can show a phone-sized welcome.
const WIDE_INTRO = 700;
// Leave the connect action above the bottom inset on short phones.
const SHORT_INTRO = 620;
// On an SE-sized screen the English headline takes three lines. Make
// room for the demo without dropping the explanation or shrinking type.
const COMPACT_INTRO = 720;
const COMPACT_SPLIT = 480;
/** Scroll samples closer than this are merged; the paint needs a velocity, not every frame. */
const DRIFT_SAMPLE_MS = 32;
type IntroLayout = 'wide' | 'stack' | 'compact' | 'short' | 'landscape';

function introLayout(width: number, height: number): IntroLayout {
  if (width >= WIDE_INTRO) return 'wide';
  if (height < SHORT_INTRO) return width >= COMPACT_SPLIT ? 'landscape' : 'short';
  // The regular cover grows with the width. A three-button navigation bar
  // can leave less than two screen widths for the illustration and actions.
  if (Platform.OS === 'android' && height < width * 2) return 'compact';
  return height < COMPACT_INTRO ? 'compact' : 'stack';
}

export function WelcomeScreen({ onConnect, onGuides, onClose, onSettings }: Props): React.JSX.Element {
  const { t } = useTranslation('config');
  const { theme: { colors }, resolvedScheme } = useAppTheme();
  const insets = useSetupInsets();
  const reducedMotion = useReducedMotion();
  const frame = useSafeAreaFrame();
  const [pane, setPane] = React.useState<{ width: number; height: number }>();
  // The full-height cover can put Connect where Demo will land one frame
  // later. Use the provider's current frame until the actual pane is measured.
  const { width, height } = pane ?? frame;
  const layoutMode = introLayout(width - insets.left - insets.right, height - insets.top - insets.bottom);
  const wide = layoutMode === 'wide' || layoutMode === 'landscape';
  const short = layoutMode === 'short' || layoutMode === 'landscape';
  const compact = short || layoutMode === 'compact';
  const artwork = React.useRef<BreezeArtworkHandle>(null);
  const lastScroll = React.useRef<{ y: number; at: number } | null>(null);
  // Velocity from offsets: Android reports no scroll velocity, and the bounce past the top counts too.
  const onScroll = React.useCallback(({ nativeEvent }: { nativeEvent: { contentOffset: { y: number } } }) => {
    const y = nativeEvent.contentOffset.y;
    const at = Date.now();
    const last = lastScroll.current;
    if (last && at - last.at < DRIFT_SAMPLE_MS) return;
    lastScroll.current = { y, at };
    if (last && at - last.at < 200) artwork.current?.drift(((y - last.y) / (at - last.at)) * 1000);
  }, []);
  const [demo, setDemo] = React.useState(false);
  const closeDemo = React.useCallback(() => {
    analyticsEvents.onboardingDemo('close');
    setPane(undefined);
    setDemo(false);
  }, []);
  if (demo) return <PairingDemo onClose={closeDemo} onConnect={onConnect} />;
  return (
    <View testID="welcome-screen"
      onLayout={({ nativeEvent: { layout } }) => setPane({ width: layout.width, height: layout.height })}
      style={[styles.screen, insets.frame, { backgroundColor: colors.canvas }]}>
      <View style={styles.header}>
        <View style={styles.wordmark}>
          <Companion size={IconSize.lg} />
          <Text style={[styles.brand, { color: colors.ink }]}>{t('Clawket')}</Text>
        </View>
        {onSettings && !onClose ? <FloatingButton testID="welcome-settings" icon={Settings} appearance="plain" onPress={onSettings} accessibilityLabel={t('Settings')} /> : null}
        {onClose ? <FloatingButton icon={X} appearance="plain" onPress={onClose} accessibilityLabel={t('Close', { ns: 'common' })} /> : null}
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.footer }]} showsVerticalScrollIndicator={false}
        onScroll={reducedMotion ? undefined : onScroll} scrollEventThrottle={16}>
        <View testID="welcome-intro" style={[styles.introduction, wide && styles.wide, compact && styles.shortIntro]}>
          <Animated.View
            testID="welcome-cover"
            accessible={false}
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            entering={reducedMotion ? undefined : FadeIn.duration(Motion.duration.slow)}
            style={[styles.artwork, wide && styles.column, layoutMode === 'short' && styles.shortArt,
              layoutMode === 'compact' && styles.compactArt,
              layoutMode === 'landscape' && styles.sideArt, { backgroundColor: colors.surface }]}
          >
            <BreezeArtwork ref={artwork} dusk={resolvedScheme === 'dark'} />
          </Animated.View>
          <Animated.View entering={reducedMotion ? undefined : FadeIn.duration(Motion.duration.slow)}
            style={[styles.copy, wide && styles.column, compact && styles.shortCopy,
              layoutMode === 'landscape' && styles.sideCopy]}>
            <Text accessibilityRole="header" style={[styles.title, { color: colors.ink }]}>{t('Away from your computer?\nKeep chatting.')}</Text>
            {!short && (
              <Text style={[styles.subtitle, { color: colors.inkSecondary }]}>{t('Send tasks to the AI assistants on your computer.')}</Text>
            )}
            <View testID="welcome-agents" accessible accessibilityLabel={AGENT_NAMES} style={styles.agents}>
              <View
                testID="welcome-agent-marks"
                accessible={false}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={styles.marks}
              >
                {WELCOME_AGENTS.map((agent, index) => (
                  <View
                    key={agent.platform}
                    testID={`welcome-agent-${agent.platform}`}
                    style={[
                      styles.markRing,
                      { backgroundColor: colors.canvas },
                      index > 0 ? styles.markOverlap : null,
                    ]}
                  >
                    <PlatformDisc platform={agent.platform} size={MARK_SIZE} glyph={MARK_GLYPH} />
                    {/* A white disc would dissolve into the canvas without its hairline edge. */}
                    <View pointerEvents="none" style={[styles.markEdge, { borderColor: colors.line }]} />
                  </View>
                ))}
              </View>
            </View>
            <View style={[styles.actions, compact && styles.shortActions]}>
              <View testID="welcome-primary-actions" style={styles.primaryActions}>
                <Button testID="welcome-connect" size="lg" multiline label={t('Connect a computer')} onPress={onConnect} />
                <Button testID="welcome-demo" size="lg" variant="secondary" multiline label={t('Try a demo')}
                  onPress={() => { analyticsEvents.onboardingDemo('open'); setDemo(true); }} />
              </View>
              {onGuides && <Button testID="welcome-guides" variant="text" multiline label={t('How do I install an AI assistant?')} onPress={onGuides} />}
              <Button
                testID="welcome-open-source"
                label={t('Clawket is open source')}
                variant="text"
                icon={ArrowUpRight}
                accessibilityRole="link"
                multiline
                onPress={() => { void openExternalUrl(CLAWKET_GITHUB_REPO_URL, () => undefined); }}
              />
            </View>
          </Animated.View>
        </View>
      </ScrollView>
    </View>
  );
}

/** A local example, deliberately outside the runtime, permissions and conversation history. */
function PairingDemo({ onClose, onConnect }: { onClose: () => void; onConnect: () => void }) {
  const { t } = useTranslation('config');
  const { theme: { colors } } = useAppTheme();
  const insets = useSetupInsets();
  const [step, setStep] = React.useState<'task' | 'approval' | 'done'>('task');
  const sample = sampleTask(t);
  const approve = t('Allow', { ns: 'chat' });
  React.useEffect(() => {
    if (Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { onClose(); return true; });
    return () => subscription.remove();
  }, [onClose]);
  return (
    <View testID="welcome-example" style={[styles.screen, insets.frame, { backgroundColor: colors.canvas }]}>
      <View style={styles.header}>
        <View style={[styles.wordmark, styles.demoIdentity]}>
          <PlatformDisc platform={DEMO_AGENT.platform} size={MARK_SIZE} glyph={MARK_GLYPH} />
          <View style={styles.demoIdentity} accessible accessibilityRole="header"
            accessibilityLabel={`${DEMO_AGENT.name} · ${sample.title}`}>
            <Text style={[styles.brand, { color: colors.ink }]}>{DEMO_AGENT.name}</Text>
            <Text style={[styles.subtitle, { color: colors.inkSecondary }]}>{sample.title}</Text>
          </View>
        </View>
        <FloatingButton icon={X} appearance="plain" onPress={onClose} accessibilityLabel={t('Close', { ns: 'common' })} />
      </View>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: insets.footer }]}>
        <View style={[styles.introduction, styles.demoThread]}>
          {step === 'task' ? <>
            <View style={styles.demoPrompt}>
              <Companion pose="curious" />
              <Text style={[styles.demoHint, { color: colors.inkSecondary }]}>{sample.hint}</Text>
            </View>
            <View style={[styles.demoComposer, { backgroundColor: colors.surface }]}>
              <Text testID="demo-draft" style={[styles.demoDraft, { color: colors.ink }]}>{sample.task}</Text>
              <FloatingButton testID="demo-send" icon={ArrowUp} appearance="ink" accessibilityLabel={sample.send}
                onPress={() => setStep('approval')} />
            </View>
          </> : <>
            <View accessibilityLiveRegion="polite" style={styles.demoMessages}>
              <MessageEntrance animate animationKey="demo-task" motion="sent">
                <Bubble testID="demo-sent" role="user" selectable={false}>{sample.task}</Bubble>
              </MessageEntrance>
              <MessageEntrance animate animationKey="demo-question" motion="reply">
                <Bubble testID="demo-question" role="assistant" selectable={false}>{sample.question}</Bubble>
              </MessageEntrance>
              {step === 'done' && <>
                <MessageEntrance animate animationKey="demo-confirmation" motion="sent">
                  <Bubble role="user" selectable={false}>{approve}</Bubble>
                </MessageEntrance>
                <MessageEntrance animate animationKey="demo-result" motion="reply">
                  <Bubble testID="demo-result" role="assistant" selectable={false}>{sample.result}</Bubble>
                </MessageEntrance>
              </>}
            </View>
            {step === 'approval' ? (
              <View style={styles.demoChoices}>
                <Button testID="demo-deny" variant="secondary" size="lg" multiline style={styles.demoChoice}
                  label={t('Reject', { ns: 'chat' })} accessibilityHint={sample.question} onPress={onClose} />
                <Button testID="demo-approve" size="lg" multiline style={styles.demoChoice} label={approve} accessibilityHint={sample.question}
                  onPress={() => { analyticsEvents.onboardingDemo('approve'); setStep('done'); }} />
              </View>
            ) : <Button testID="demo-connect" size="lg" multiline label={t('Connect a computer')}
              onPress={() => { analyticsEvents.onboardingDemo('connect'); onConnect(); }} />}
          </>}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  demoIdentity: { flexShrink: 1 },
  demoThread: { justifyContent: 'flex-end' },
  demoPrompt: { flexGrow: 1, gap: Space.lg, alignItems: 'center', justifyContent: 'center' },
  demoHint: { fontSize: FontSize.title, lineHeight: LineHeight.title, textAlign: 'center' },
  demoComposer: { flexDirection: 'row', gap: Space.sm, alignItems: 'center', padding: Space.xs, paddingStart: Space.lg, borderRadius: Radius.bottomSheet },
  demoDraft: { flex: 1, fontSize: FontSize.title, lineHeight: LineHeight.title },
  demoMessages: { gap: Space.md },
  demoChoices: { flexDirection: 'row', gap: Space.md },
  demoChoice: { flex: 1 },
  screen: { flex: 1 },
  header: { minHeight: 60, paddingHorizontal: Space.xl, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  wordmark: { flexDirection: 'row', alignItems: 'center', gap: Space.sm },
  brand: { fontSize: FontSize.title, lineHeight: LineHeight.title, fontWeight: FontWeight.semibold },
  content: { flexGrow: 1, alignItems: 'center', paddingHorizontal: Space.xl, paddingTop: Space.sm },
  introduction: { flexGrow: 1, width: '100%', maxWidth: 480, gap: Space.xl },
  shortIntro: { gap: Space.md },
  // Keep both the cat and the plane in the centre crop and make room
  // for the demo, setup guide and open-source link on a 320 × 568 screen.
  shortArt: { aspectRatio: 2.32 },
  compactArt: { aspectRatio: 2.05 },
  // Short landscape phones keep the six marks together in the wider column.
  sideArt: { aspectRatio: 1.32 },
  sideCopy: { minWidth: 272 },
  shortCopy: { gap: Space.sm },
  shortActions: { paddingTop: Space.xs },
  wide: { flexDirection: 'row', maxWidth: 960, alignItems: 'center', gap: Space.xxl },
  column: { flex: 1, width: undefined },
  artwork: { width: '100%', aspectRatio: 1.36, borderRadius: Radius.xl, overflow: 'hidden' },
  copy: { flexGrow: 1, gap: Space.md },
  title: { fontSize: FontSize.display, lineHeight: LineHeight.display, fontWeight: FontWeight.semibold },
  subtitle: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary },
  agents: { flexDirection: 'row', alignSelf: 'flex-start', alignItems: 'center', minHeight: ControlSize.floatingButton },
  // Always left to right, like the names line under it, including in Arabic.
  marks: { flexDirection: 'row', alignItems: 'center', direction: 'ltr' },
  markRing: { padding: MARK_RING, borderRadius: Radius.full },
  markOverlap: { marginLeft: -MARK_OVERLAP },
  markEdge: {
    position: 'absolute',
    top: MARK_RING,
    left: MARK_RING,
    width: MARK_SIZE,
    height: MARK_SIZE,
    borderRadius: Radius.full,
    borderWidth: StyleSheet.hairlineWidth,
  },
  actions: { marginTop: 'auto', gap: Space.xs, paddingTop: Space.xl },
  // The two filled actions share one height and keep clear of each other; text links stay tight.
  primaryActions: { gap: Space.md, marginBottom: Space.sm },
});
