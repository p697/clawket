import type { AppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import { showNoticeAlert } from '../utils/notice-alert';
import { destination, openPage } from './pages';

jest.mock('../utils/notice-alert', () => ({ showNoticeAlert: jest.fn() }));

function fixture(kind: string) {
  const connection = { id: 'right', backendKind: kind };
  const session = 'agent:person:main/alpha';
  const agent = { agentId: 'person', mainSessionKey: session };
  const nav = jest.fn();
  const pay = jest.fn();
  const services = {
    translate: (key: string) => key,
    classic: { sessionPanelRef: { current: { open: jest.fn() } }, setArchivesVisible: jest.fn() },
    rootNavigationRef: { isReady: () => true, navigate: nav },
    canAccessConnection: () => true, canAccessRosterAgent: () => true, canAddSettingsConnection: true, presentPaywall: pay,
    connections: {
      connections: [{ ...connection, id: 'other' }, connection],
      roster: [{ connection, source: 'live', agents: [{ agent, sessions: [{ agentId: 'person', key: session }] }] }],
    },
  } as unknown as AppServices;
  const key = sourceIdOf(connection.id) + '/' + kind + ':' + session;
  return { nav, pay, services, key, session };
}

it.each(['openclaw', 'hermes', 'pi', 'codex', 'claude-code', 'deepseek', 'local-model'])(
  'opens the right native Thread for %s, preserving opaque session keys and requiring draft review', kind => {
    const { nav, services, key, session } = fixture(kind);
    openPage(services, { name: 'thread', key, draft: 'check first' });
    expect(nav).toHaveBeenCalledWith('Thread', {
      connectionId: 'right', agentId: 'person', sessionKey: session, from: 'roster',
      composerDraft: { id: expect.any(String), text: 'check first' },
    });
    expect(destination(services.connections, key.replace('person', 'unknown'))).toBeUndefined();
    expect(destination(services.connections, key.replace(kind, 'wrong'))).toBeUndefined();
    expect(destination(services.connections, key.replace(sourceIdOf('right'), sourceIdOf('other')))).toBeUndefined();
  },
);

it('keeps locked rows and connection creation behind their native paywalls', () => {
  const { nav, pay, services, key } = fixture('hermes');
  openPage({ ...services, canAccessRosterAgent: () => false }, { name: 'thread', key });
  openPage({ ...services, canAddSettingsConnection: false }, { name: 'connect' });
  expect(pay).toHaveBeenCalledWith('agents', expect.any(Function));
  expect(pay).toHaveBeenCalledWith('gatewayConnections', expect.any(Function));
  expect(nav).not.toHaveBeenCalled();
});

it('does not send a draft to another computer when its original conversation disappeared', () => {
  const { nav, services, key } = fixture('openclaw');
  openPage(services, { name: 'thread', key: key.replace(sourceIdOf('right'), sourceIdOf('other')), draft: 'private' });
  expect(showNoticeAlert).toHaveBeenCalledWith('Could not open this conversation', 'None of your connections lists this conversation.');
  expect(nav).not.toHaveBeenCalled();
});

it('marks a cached Thread so its live list can send a deleted session back to the picker', () => {
  const { nav, services, key } = fixture('hermes');
  const connections = { ...services.connections, roster: services.connections.roster.map(row => ({ ...row, source: 'cache' as const })) };
  openPage({ ...services, connections }, { name: 'thread', key });
  expect(nav).toHaveBeenCalledWith('Thread', expect.objectContaining({ connectionId: 'right', cachedEntry: true }));
});

it('opens a native session panel scoped to the matching Agent and reuses the actual connection settings', () => {
  const { nav, services, session } = fixture('hermes');
  const source = sourceIdOf('right');
  openPage(services, { name: 'sessions', source, agent: 'hermes' });
  openPage(services, { name: 'agent', source, agent: 'person', section: 'connection' });
  expect(services.classic.sessionPanelRef.current?.open).toHaveBeenCalledWith({
    connectionId: 'right', agentId: 'person', sessionKey: session,
  });
  expect(nav).toHaveBeenCalledWith('Connection', { connectionId: 'right' });
  openPage(services, { name: 'agent', source, agent: 'wrong' });
  expect(nav).toHaveBeenCalledTimes(1);
});

it('reuses the original favorites list and saved conversations on the phone', () => {
  const { nav, services } = fixture('openclaw');
  openPage(services, { name: 'favorites' });
  openPage(services, { name: 'archives' });
  expect(nav).toHaveBeenCalledWith('Search');
  expect(services.classic.setArchivesVisible).toHaveBeenCalledWith(true);
});
