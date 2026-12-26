import { levelOf, type Item } from '@clawket/inbox';
import { aggregateRoster } from '../connection/registry/roster-cache';
import { withLinks } from '../link/slots';
import { accessOf } from './access';
import { sourceIdOf } from './ids';

it.each(['openclaw', 'hermes'] as const)('retains existing %s access after automatic pairing and grace expiry', (backendKind) => {
  const linked = 'l0123456789abcdef';
  const old = sourceIdOf('home');
  const roster = aggregateRoster([{
    connection: { id: 'home', backendKind, transportKind: 'relay', label: 'Same', createdAt: 1, isFreeSlot: false },
    agents: [
      { connectionId: 'home', agentId: 'usual', name: 'Usual', isMain: true, mainSessionKey: 'usual:main' },
      { connectionId: 'home', agentId: 'extra', name: 'Other', isMain: false, mainSessionKey: 'extra:main' },
    ],
    sessions: [], source: 'live', syncedAt: 1,
  }], 'home');
  const levels = (now: number, fingerprint: string) => {
    const base = accessOf({
      roster, canAdd: false, loading: false,
      manualSessions: [{ connectionId: 'home', agentId: 'usual', key: 'made' }],
      entitlement: { now, isPro: false, freeConnectionId: 'home', graceUntil: 10_000 },
    });
    const access = withLinks(base, 'home', [{ source: linked, agent: backendKind, at: 1, replaces: ['match'] }],
      new Map([[old, fingerprint]]));
    const read = (source: string) => ['usual:main', 'made', 'imported', 'extra:main'].map(session => {
      const person = session === 'extra:main' ? 'extra' : 'usual';
      const item = { key: source + '/' + backendKind + ':' + session, agent: backendKind,
        place: { kind: 'person', id: source + '/' + person, name: person }, main: session.endsWith(':main') } as Item;
      return levelOf(access, item);
    });
    return [read(old), read(linked)];
  };
  const free = ['open', 'open', 'preview', 'locked'];
  const all = Array(4).fill('open');
  expect(levels(9_999, 'match')).toEqual([all, all]);
  expect(levels(10_001, 'match')).toEqual([free, free]);
  expect(levels(10_001, 'same-name-only')).toEqual([free, Array(4).fill('locked')]);
});
