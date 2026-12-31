import { itemKey, resolveCronRunSessionKey, splitInner, splitKey, type NativePage } from '@clawket/inbox';
import { sessionActivityAt, type BackendKind } from '@clawket/agent-protocol';
import type { AppServices } from '../app/services-context';
import type { ConnectionRuntimeSnapshot } from '../connection';
import { agentIdFromSessionKey } from '../chat/agentActivity';
import { findSessionOwners } from '../services/session-owner';
import { showNoticeAlert } from '../utils/notice-alert';
import { hasAssistants, sourceIdOf } from '../inbox-source/ids';
import type { RootStackParamList } from '../navigation/root-stack';

export const pages: NativePage['name'][] = [
  'connections', 'connect', 'openclaw-direct', 'connection', 'agent', 'sessions', 'thread', 'account',
  'appearance', 'bridge-update', 'release-notes', 'help', 'account-section', 'favorites', 'archives',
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
  const [listed] = findSessionOwners([group], parts.session);
  if (listed) return listed;
  // A job row in the inbox can represent several runs. Only its newest run belongs to the native thread.
  const run = group.agents.flatMap(({ sessions }) => sessions)
    .filter((s) => resolveCronRunSessionKey(s.key) === parts.session)
    .sort((a, b) => (sessionActivityAt(b) ?? 0) - (sessionActivityAt(a) ?? 0))[0];
  return run && findSessionOwners([group], run.key)[0];
}

/** A notification can name a conversation the saved list does not have yet. Its key says whose it is. */
export function assistantThread(snapshot: ConnectionRuntimeSnapshot, source: string, inner: string) {
  const listed = destination(snapshot, itemKey(source, inner));
  if (listed) return listed;
  const saved = connectionOf(snapshot, source);
  const session = splitInner(inner)?.session;
  const agents = snapshot.roster.find((entry) => entry.connection.id === saved?.id)?.agents.map(({ agent }) => agent);
  if (!saved || !session || !agents?.length) return;
  const agent = agents.find(({ agentId }) => agentId === agentIdFromSessionKey(session)) ?? agents.find(({ isMain }) => isMain) ?? agents[0]!;
  return { connectionId: saved.id, agentId: agent.agentId, sessionKey: session };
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
      const parts = splitKey(page.key);
      const target = parts && hasAssistants(parts.agent as BackendKind)
        ? assistantThread(connections, parts.source, parts.inner) : destination(connections, page.key);
      if (!target) {
        showNoticeAlert(services.translate('Could not open this conversation', { ns: 'common' }),
          services.translate('None of your connections lists this conversation.', { ns: 'common' }));
        return;
      }
      const cached = connections.roster.some(group => group.connection.id === target.connectionId && group.source === 'cache');
      const params: RootStackParamList['Thread'] = {
        ...target, from: 'roster', ...(cached && { cachedEntry: true }),
        ...(page.draft && { composerDraft: { id: String(Date.now()), text: page.draft } }),
      };
      return authorized(target, () => nav.navigate('Thread', params));
    }
    case 'sessions':
    case 'agent': {
      const saved = connectionOf(connections, page.source);
      const group = connections.roster.find(({ connection }) => connection.id === saved?.id);
      if (!group) return;
      const person = group.agents.find(({ agent }) => agent.agentId === page.agent)
        ?? (page.agent === saved?.backendKind
          ? group.agents.find(({ agent }) => agent.isMain) ?? (group.agents.length === 1 ? group.agents[0] : undefined)
          : undefined);
      if (!person) return;
      const target = { connectionId: group.connection.id, agentId: person.agent.agentId };
      return authorized(target, () => {
        if (page.name === 'sessions') {
          services.classic.sessionPanelRef.current?.open({ ...target, sessionKey: person.agent.mainSessionKey });
        } else if (page.section === 'connection') nav.navigate('Connection', { connectionId: target.connectionId });
        else if (page.section) nav.navigate('AgentSettingsSection', { ...target, section: page.section });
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
    case 'favorites': return nav.navigate('Search');
    case 'archives': return services.classic.setArchivesVisible(true);
    case 'account': return nav.navigate('AccountSettings');
    case 'account-section': return nav.navigate('AccountSettingsSection', { section: page.section });
    case 'appearance': return nav.navigate('ChatAppearance');
    case 'bridge-update': return nav.navigate('BridgeUpgrade');
    case 'release-notes': return nav.navigate('ReleaseNotes');
    case 'help': return nav.navigate('HelpCenter');
  }
}
