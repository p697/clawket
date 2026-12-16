import React, { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { BottomSheetScrollView } from '@gorhom/bottom-sheet';
import { useTranslation } from 'react-i18next';
import type { AgentAdapter, AgentDescriptor, ProjectDescriptor } from '@clawket/agent-protocol';
import { getConnectionRuntime, type ConnectionRuntimeSnapshot } from '../../connection';
import { Banner } from '../../components/ui/Banner';
import { AgentAvatar } from '../../components/ui/AgentAvatar';
import { numberedAgent } from '../../chat/rosterLabels';
import { sessionProjectLabels } from '../../chat/projectLabels';
import { SettingsGroup, SettingsRow } from '../../components/ui/SettingsGroup';
import { Sheet } from '../../components/ui/Sheet';
import { useAppTheme } from '../../theme';
import { FontSize, LineHeight, Space } from '../../theme/tokens';
import { rosterBackendAccessibilityName } from './model';
import { ProjectPicker } from '../SessionPanel/ProjectPicker';
import { createSessionForPresentation } from '../SessionPanel/create-session';

type Access = (connectionId: string, agentId: string) => boolean;
type Scope = Readonly<{ connectionId: string; agentId: string; sessionKey: string }>;

export function chatTargets(snapshot: ConnectionRuntimeSnapshot, allowed: Access): AgentDescriptor[] {
  const adapter = snapshot.activeAdapter;
  if (!snapshot.initialized || snapshot.error || !adapter || adapter.state !== 'ready' || snapshot.activeState !== 'ready'
    || adapter.connection.id !== snapshot.activeConnectionId || snapshot.recovering || snapshot.recoveryFailed || snapshot.switching
    || !adapter.capabilities.sessionCreate || !adapter.createSession || (adapter.capabilities.projects && !adapter.projects)) return [];
  const group = snapshot.roster.find(row => row.connection.id === adapter.connection.id && row.source === 'live');
  return group?.agents.map(row => row.agent)
    .filter(agent => agent.connectionId === adapter.connection.id && allowed(agent.connectionId, agent.agentId)) ?? [];
}

/** Only a deliberate Agent or project selection can create a conversation. */
export function NewChatSheet({ adapter, targets, roster, agentNumber, allowed, onClose, onCreated }: Readonly<{
  adapter: AgentAdapter;
  targets: AgentDescriptor[];
  roster: ConnectionRuntimeSnapshot['roster'];
  agentNumber: (connectionId: string, agentId: string) => number | undefined;
  allowed: Access;
  onClose: () => void;
  onCreated: (scope: Scope) => void;
}>): React.JSX.Element {
  const { t } = useTranslation(['common', 'chat']);
  const { theme: { colors } } = useAppTheme();
  const [chosen, setChosen] = useState(adapter.capabilities.projects && targets.length === 1 ? targets[0].agentId : null);
  const [projects, setProjects] = useState<ProjectDescriptor[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const live = useRef(true);
  const writing = useRef(false);
  const access = useRef(allowed);
  access.current = allowed;
  const agent = targets.find(row => row.agentId === chosen);
  const selectingProject = Boolean(agent && adapter.capabilities.projects);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; };
  }, []);
  useEffect(() => {
    if (!selectingProject || !adapter.projects) return;
    let current = true;
    setError(false);
    setProjects(null);
    void adapter.projects.list().then(rows => {
      if (current) setProjects(rows);
    }).catch(() => { if (current) setError(true); });
    return () => { current = false; };
  }, [adapter, attempt, selectingProject]);
  const close = () => {
    live.current = false;
    onClose();
  };
  const create = async (target: AgentDescriptor, projectId?: string) => {
    if (writing.current || !live.current) return;
    const canPresent = () => {
      const snapshot = getConnectionRuntime().getSnapshot();
      return live.current && adapter === snapshot.activeAdapter
        && chatTargets(snapshot, access.current).some(row => row.agentId === target.agentId);
    };
    if (!canPresent()) { close(); return; }
    if (adapter.capabilities.projects && !projects?.some(row => row.id === projectId && row.available)) return;
    writing.current = true;
    setBusy(true);
    setError(false);
    try {
      const opened = await createSessionForPresentation(adapter, target.agentId, projectId, canPresent, session => {
        close();
        onCreated({ connectionId: target.connectionId, agentId: target.agentId, sessionKey: session.key });
      });
      if (!opened && live.current) close();
    } catch {
      if (live.current) setError(true);
    } finally {
      writing.current = false;
      if (live.current) setBusy(false);
    }
  };
  const empty = projects && !projects.some(row => row.available);
  const status = error || empty ? (
    <Banner message={empty ? t('No results') : t('Unable to start a new chat', { ns: 'chat' })}
      actionLabel={selectingProject && (!projects || empty) ? t('Retry') : undefined}
      onAction={() => setAttempt(value => value + 1)} />
  ) : busy || (selectingProject && !projects) ? (
    <Text accessibilityLiveRegion="polite" style={[styles.loading, { color: colors.inkSecondary }]}>{t('Loading...')}</Text>
  ) : null;
  const { backendKind, label } = adapter.connection;
  const name = (target: AgentDescriptor) => numberedAgent(target.name, agentNumber(target.connectionId, target.agentId));
  const context = [rosterBackendAccessibilityName({ backendKind, name: label }), label].filter(Boolean).join(' · ');
  if (selectingProject && agent) {
    const owner = roster.find(entry => entry.source === 'live' && entry.connection.id === agent.connectionId)
      ?.agents.find(row => row.agent.agentId === agent.agentId && row.agent.connectionId === agent.connectionId);
    return <ProjectPicker visible projects={projects ?? []} creating selected={null} onClose={close}
      labels={sessionProjectLabels(agent, owner?.sessions ?? [], projects ?? [])}
      context={agentNumber(agent.connectionId, agent.agentId) ? [name(agent), context].filter(Boolean).join(' · ') : context}
      status={status} disabled={busy}
      onSelect={id => { if (id) void create(agent, id); }} />;
  }
  return (
    <Sheet visible title={t('New session')} onClose={close} closeAccessibilityLabel={t('Close')}
      testID="roster-new-chat-agents" snapPoints={['55%', '90%']}>
      <BottomSheetScrollView contentContainerStyle={styles.body}>
        {status}
        <SettingsGroup chrome="plain">
          {targets.map(target => <SettingsRow key={target.agentId} title={name(target)} subtitle={context}
            leading={<AgentAvatar variant="sheet" agentId={target.agentId} name={target.name}
              emoji={target.emoji} avatarUrl={target.avatarUrl} platform={backendKind}
              testID={`roster-create-face-${target.agentId}`} />}
            disabled={busy} testID={`roster-create-${target.agentId}`}
            onPress={() => { if (adapter.capabilities.projects) setChosen(target.agentId); else void create(target); }} />)}
        </SettingsGroup>
      </BottomSheetScrollView>
    </Sheet>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: Space.lg, paddingBottom: Space.xl },
  loading: { fontSize: FontSize.secondary, lineHeight: LineHeight.secondary, textAlign: 'center', paddingVertical: Space.lg },
});
