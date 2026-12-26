import { resolveCronRunSessionKey, splitKey, type NativePage } from '@clawket/inbox';
import { sessionActivityAt } from '@clawket/agent-protocol';
import type { AppServices } from '../app/services-context';
import type { ConnectionRuntimeSnapshot } from '../connection';
import { sourceIdOf } from '../inbox-source/ids';
import type { RootStackParamList } from '../navigation/root-stack';

export const pages: NativePage['name'][] = [
  'connections', 'connect', 'openclaw-direct', 'connection', 'agent', 'thread', 'account',
  'appearance', 'bridge-update', 'release-notes', 'help', 'account-section',
];

const connectionOf = (snapshot: ConnectionRuntimeSnapshot, source: string) =>
  snapshot.connections.find((connection) => sourceIdOf(connection.id) === source);

/** 'agent' in a page key is the product. The native Thread needs the actual member in that product. */
export function destination(snapshot: ConnectionRuntimeSnapshot, key: string) {
  const parts = splitKey(key);
  if (!parts) return;
  const saved = connectionOf(snapshot, parts.source);
  if (!saved || saved.backendKind !== parts.agent) return;
  const group = snapshot.roster.find((entry) => entry.connection.id === saved.id);
  if (!group) return;
  const rows = group.agents.flatMap(({ sessions }) => sessions);
  const row = rows.find((s) => s.key === parts.session)
    ?? rows.filter((s) => resolveCronRunSessionKey(s.key) === parts.session)
      .sort((a, b) => (sessionActivityAt(b) ?? 0) - (sessionActivityAt(a) ?? 0))[0];
  const owner = row?.agentId ?? group.agents.find(({ agent }) => agent.mainSessionKey === parts.session)?.agent.agentId;
  if (!owner) return;
  return { connectionId: saved.id, agentId: owner, sessionKey: row?.key ?? parts.session };
}

export function openPage(services: AppServices, page: NativePage): void {
  const {
    rootNavigationRef: nav, canAccessRosterAgent, canAccessConnection, connections, canAddSettingsConnection, presentPaywall,
  } = services;
  if (!nav.isReady() || services.paywallVisible || services.announcementVisible) return;
  const add = (open: () => void) => {
    if (canAddSettingsConnection) open();
    else presentPaywall('gatewayConnections', open);
  };
  const authorized = ({ connectionId, agentId }: { connectionId: string; agentId: string }, open: () => void) => {
    if (canAccessRosterAgent(connectionId, agentId)) open();
    else presentPaywall(canAccessConnection(connectionId) ? 'agents' : 'gatewayConnections', open);
  };
  switch (page.name) {
    case 'thread': {
      const target = destination(connections, page.key);
      if (!target) return;
      const params: RootStackParamList['Thread'] = {
        ...target, from: 'roster',
        ...(page.draft && { composerDraft: { id: String(Date.now()), text: page.draft } }),
      };
      return authorized(target, () => nav.navigate('Thread', params));
    }
    case 'agent': {
      const saved = connectionOf(connections, page.source);
      const group = connections.roster.find(({ connection }) => connection.id === saved?.id);
      if (!group?.agents.some(({ agent }) => agent.agentId === page.agent)) return;
      const target = { connectionId: group.connection.id, agentId: page.agent };
      return authorized(target, () => {
        if (page.section) nav.navigate('AgentSettingsSection', { ...target, section: page.section });
        else nav.navigate('AgentSettings', target);
      });
    }
    case 'connection': {
      const saved = connectionOf(connections, page.source);
      if (saved) nav.navigate('Connection', { connectionId: saved.id });
      return;
    }
    case 'connect': return add(() => nav.navigate('Onboarding', { presentation: 'modal' }));
    case 'openclaw-direct': return add(() => nav.navigate('OpenClawDirect'));
    case 'connections': return nav.navigate('Connections');
    case 'account': return nav.navigate('AccountSettings');
    case 'account-section': return nav.navigate('AccountSettingsSection', { section: page.section });
    case 'appearance': return nav.navigate('ChatAppearance');
    case 'bridge-update': return nav.navigate('BridgeUpgrade');
    case 'release-notes': return nav.navigate('ReleaseNotes');
    case 'help': return nav.navigate('HelpCenter');
  }
}
