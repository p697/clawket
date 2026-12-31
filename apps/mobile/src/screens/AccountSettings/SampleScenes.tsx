import React, { useState } from 'react';
import { CAPABILITY_MATRIX, type BackendKind, type ConnectionDescriptor } from '@clawket/agent-protocol';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { SettingsDivider, SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { outageCopy } from '../../connection/outage-copy';
import type { ConnectionOutage } from '../../connection/reachability';
import type { UiMessage } from '../../types/chat';
import { AgentSettingsView } from '../AgentSettings/AgentSettingsScreen';
import { ConnectionsView } from '../Connection/ConnectionsScreen';
import { createThreadCopy } from '../Thread/ThreadScreen';
import { ThreadView } from '../Thread/ThreadView';
import type { ThreadRunCard } from '../Thread/model';

export const SAMPLE_SCENES = ['outage', 'starters', 'scheduled', 'computers', 'profile'] as const;
export type SampleScene = typeof SAMPLE_SCENES[number];

const noop = () => {};
const AGENT = 'sample';
const SESSION = 'agent:sample:main';
const DAY = 86_400_000;

/** Invented content only. Gallery samples are not product copy, so they are not in the catalogs. */
function samples(chinese: boolean) {
  const say = (zh: string, en: string) => chinese ? zh : en;
  const today = new Date().setHours(0, 0, 0, 0);
  const messages: UiMessage[] = [
    { id: 'thanks', role: 'user', text: say('好，周末再说', 'Good, let us leave it for the weekend'), timestampMs: today + 8.4 * 3_600_000 },
    { id: 'briefing', role: 'assistant', timestampMs: today + 8 * 3_600_000,
      text: say('早上好。今天有两个会，10 点和 15 点。\n\n快递在路上，预计下午到。傍晚有雨，出门带伞。', 'Good morning. Two meetings today, at 10 and 15.\n\nYour parcel arrives this afternoon. Rain in the evening, so take an umbrella.') },
    { id: 'answer', role: 'assistant', timestampMs: today - DAY + 21.2 * 3_600_000,
      text: say('记下了，周六上午提醒你换净水器滤芯。', 'Noted. I will remind you on Saturday morning to change the water filter.') },
    { id: 'question', role: 'user', timestampMs: today - DAY + 21.1 * 3_600_000,
      text: say('提醒我换净水器的滤芯', 'Remind me to change the water filter') },
  ];
  const run = (id: string, title: string, at: number, status: 'succeeded' | 'failed' = 'succeeded', summary?: string): ThreadRunCard => ({
    id, kind: 'cron', jobId: id, agentId: AGENT, title, status, runnable: true, canOpenLogs: status === 'failed', updatedAt: at, summary,
    statusLabel: status === 'failed' ? say('失败', 'Failed') : say('完成', 'Completed'),
    timeLabel: new Date(at).toTimeString().slice(0, 5),
  });
  const runCards = [
    run('briefing-run', say('早报', 'Morning briefing'), today + 7.99 * 3_600_000, 'succeeded', messages[1]!.text),
    run('backup', say('备份相册', 'Back up photos'), today + 5 * 3_600_000),
    run('prices', say('查机票价格', 'Check flight prices'), today + 4 * 3_600_000, 'failed'),
    run('news', say('收集行业新闻', 'Collect industry news'), today + 2 * 3_600_000),
  ];
  const connection = (id: string, backendKind: BackendKind, label: string): ConnectionDescriptor => (
    { id, backendKind, transportKind: 'relay', environment: 'production', label, createdAt: 0, isFreeSlot: true });
  const [desk, den] = [say('书房', 'Study'), say('客厅', 'Living room')];
  const connections = [
    connection('codex', 'codex', `Codex · ${desk}`),
    connection('claude', 'claude-code', `Claude Code · ${desk}`),
    connection('den', 'codex', `Codex · ${den}`),
    connection('hermes', 'hermes', 'Hermes'),
    connection('openclaw', 'openclaw', 'OpenClaw'),
  ];
  const outages = new Map<string, ConnectionOutage | null>([
    ['codex', null], ['claude', null], ['hermes', { kind: 'agent-stopped' }], ['openclaw', null],
    ['den', { kind: 'computer-offline', lastSeenAt: today - DAY + 22.23 * 3_600_000 }],
  ]);
  return { say, messages, runCards, connections, outages, lastSeenAt: today - DAY + 22.23 * 3_600_000 };
}

export function SampleSceneRows({ onOpen }: Readonly<{ onOpen: (scene: SampleScene) => void }>): React.JSX.Element {
  const { t } = useTranslation(['common', 'config', 'settings', 'chat']);
  const titles: Record<SampleScene, string> = {
    outage: t('Computer is offline', { ns: 'common' }),
    starters: t('Preview', { ns: 'config' }),
    scheduled: t('Scheduled', { ns: 'common' }),
    computers: t('Computers and assistants', { ns: 'config' }),
    profile: t('Agent profile', { ns: 'settings' }),
  };
  return <SettingsGroup density="comfortable">
    {SAMPLE_SCENES.map((scene, index) => <React.Fragment key={scene}>
      {index > 0 ? <SettingsDivider inset="content" /> : null}
      <SettingsRow testID={`design-scene-${scene}`} title={titles[scene]} showChevron onPress={() => onOpen(scene)} />
    </React.Fragment>)}
  </SettingsGroup>;
}

/** One real page with invented content, so every state can be looked at without an Agent. */
export function SampleScenePage({ scene, onBack }: Readonly<{ scene: SampleScene; onBack: () => void }>): React.JSX.Element {
  const { t, i18n } = useTranslation(['chat', 'common', 'config', 'settings']);
  const insets = useSafeAreaInsets();
  const locale = i18n.resolvedLanguage || i18n.language;
  const [data] = useState(() => samples(locale.startsWith('zh')));
  const [input, setInput] = useState('');
  const [down, setDown] = useState(true);
  const [sent, setSent] = useState<UiMessage[]>([]);
  if (scene === 'computers') {
    return <ConnectionsView connections={data.connections} outages={data.outages} notices={{ status: { state: 'on', body: true }, line: t('Notifications are on.', { ns: 'settings' }) }}
      onBack={onBack} onAdd={noop} onOpen={noop} onPause={noop} onRemove={noop} />;
  }
  if (scene === 'profile') {
    return <AgentSettingsView connection={data.connections[4]!} capabilities={{ ...CAPABILITY_MATRIX.openclaw }} connectionState="ready"
      agent={{ connectionId: 'openclaw', agentId: AGENT, name: data.say('小克', 'Clawdia'), isMain: true, mainSessionKey: SESSION }}
      state="ready" isPro agentCount={1}
      summary={{ modelCount: 12, installedSkillCount: 9, cronJobCount: 6, cronFailureCount: 1, fileCount: 7, toolCount: 24,
        todayCostUsd: 1.86, todayCostMode: 'actual', lastHeartbeatAt: Date.now() - 240_000 }}
      onBack={onBack} onContinueChat={noop} onNavigate={noop} onOpenPro={noop} onRetry={noop} />;
  }
  const send = (text: string, accept?: () => void) => {
    accept?.();
    setInput('');
    setSent(current => [{ id: `sent-${current.length}`, role: 'user', text, timestampMs: Date.now(),
      ...(scene === 'outage' && down ? { delivery: 'queued' as const } : {}) }, ...current]);
  };
  const offline = scene === 'outage' && down;
  const notice = offline ? outageCopy(t, { kind: 'computer-offline', lastSeenAt: data.lastSeenAt }, { product: 'Hermes', locale }) : null;
  return <ThreadView agentId={AGENT} agentName={data.say('小克', 'Clawdia')} sessionKey={SESSION} model="" isMainSession
    topInset={insets.top} bottomInset={insets.bottom}
    capabilities={{ ...CAPABILITY_MATRIX.openclaw }} locale={locale}
    copy={{ ...createThreadCopy(t), queued: t('Sends when the computer is back', { ns: 'chat' }) }}
    state={offline ? { kind: 'offline' } : scene === 'starters' && sent.length === 0 ? { kind: 'empty' } : { kind: 'ready' }}
    outage={notice ? { notice, status: notice.status } : null}
    messages={scene === 'starters' ? sent : [...sent, ...data.messages]}
    runCards={scene === 'scheduled' ? data.runCards : []}
    firstMinute={scene === 'starters' ? sent.length > 0 ? 'over' : 'new' : undefined} onSendStarter={send}
    onRerunCron={async () => undefined} onOpenRunLogs={noop}
    input={input} isRunning={false} canSend={input.trim().length > 0} onChangeInput={setInput} onSend={accept => send(input.trim(), accept)}
    onBack={onBack} onOpenSettings={noop} onCancel={noop} onRetry={() => setDown(false)} />;
}
