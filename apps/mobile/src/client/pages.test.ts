import type { AppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import { destination, openPage } from './pages';

function fixture(kind: string) {
  const connection = { id: 'right', backendKind: kind };
  const session = 'agent:person:main/alpha';
  const agent = { agentId: 'person', mainSessionKey: session };
  const nav = jest.fn();
  const pay = jest.fn();
  const services = {
    rootNavigationRef: { isReady: () => true, navigate: nav },
    canAccessConnection: () => true, canAccessRosterAgent: () => true, canAddSettingsConnection: true, presentPaywall: pay,
    connections: {
      connections: [{ ...connection, id: 'other' }, connection],
      roster: [{ connection, agents: [{ agent, sessions: [{ agentId: 'person', key: session }] }] }],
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
