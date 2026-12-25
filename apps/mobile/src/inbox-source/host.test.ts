import { resolveCapabilities, type BackendKind } from '@clawket/agent-protocol';
import { levelOf, type Access, type Command, type Item } from '@clawket/inbox';

import { aggregateRoster } from '../connection/registry/roster-cache';
import type { Entitlement } from '../utils/pro';
import { accessOf } from './access';
import { hostOf, type HostInputs } from './host';
import { sourceIdOf } from './ids';

const BACKENDS: readonly BackendKind[] = ['openclaw', 'hermes', 'local-model', 'pi', 'codex', 'claude-code', 'deepseek-harness'];
const ALL: readonly Command[] = ['conv', 'list', 'create', 'models', 'model', 'rename', 'archive', 'remove', 'reset', 'permissions'];

const host = (agent: BackendKind, patch: Partial<HostInputs> = {}) => hostOf({
  agent, name: 'Studio', capabilities: resolveCapabilities(agent), commands: new Set(ALL), parity: true, ready: true,
  since: 5, pairRequests: 0, ...patch,
});

describe('a connection as a computer', () => {
  it('offers what its Agent can do and this source carries out, and nothing else', () => {
    const offers = Object.fromEntries(BACKENDS.map((agent) => {
      const { agents: [seat], can } = host(agent);
      return [agent, [seat!.place, seat!.models, seat!.may.join(' '), Object.keys(can).join(' ')].join(' | ')];
    }));
    expect(offers).toEqual({
      openclaw: 'person | each | rename remove reset model | conv list create models remove reset',
      hermes: 'person | shared | rename remove reset model | conv list create models remove reset',
      'local-model': 'none | shared | model | conv list models',
      pi: 'none | each | rename remove reset model copy | conv list create models remove reset',
      codex: 'project | each | rename archive remove reset model copy | conv list create models archive remove reset permissions',
      'claude-code': 'project | each | rename remove reset model copy | conv list create models remove reset',
      'deepseek-harness': 'project | each | model | conv list create models',
    });
    for (const agent of BACKENDS) {
      expect(host(agent, { commands: new Set<Command>(['list']), parity: false })).toMatchObject({
        can: { list: true }, agents: [{ may: [] }], devices: [], onboarded: true, since: 5,
      });
    }
  });

  it('says how its Agent is, and that devices wait for the owner', () => {
    const state = (patch: Partial<HostInputs>) => {
      const [seat] = host('codex', patch).agents;
      return [seat!.state, (seat!.note as { say: string }).say];
    };
    expect([
      state({ version: '3.4.0' }), state({}), state({ down: 'starting' }), state({ down: 'needs-you' }),
      state({ down: 'old-computer', version: '3.0.0' }), state({ down: 'away' }), state({ down: 'paused' }),
    ]).toEqual([
      ['ready', 'seat.connected'], ['ready', 'seat.online'], ['connecting', 'seat.connecting'], ['denied', 'seat.notAllowed'],
      ['outdated', 'seat.tooOld'], ['offline', 'seat.offline'], ['offline', 'seat.offline'],
    ]);
    expect(host('openclaw', { pairRequests: 2 }).agents[0]!.tip).toEqual({ say: 'tip.pairRequests', with: { count: 2 } });
  });
});

describe('what a free account may open', () => {
  const group = (id: string, backendKind: BackendKind) => aggregateRoster([{
    connection: { id, backendKind, transportKind: 'relay', label: id, createdAt: 1, isFreeSlot: false },
    agents: [
      { connectionId: id, agentId: 'main', name: 'Mira', isMain: true, mainSessionKey: 'agent:main:main' },
      { connectionId: id, agentId: 'second', name: 'Otto', isMain: false, mainSessionKey: 'agent:second:main' },
    ],
    sessions: [], source: 'live', syncedAt: 1,
  }], id)[0]!;
  const row = (id: string, agent: BackendKind, person: string | null, key: string, main = false) => ({
    key: `${sourceIdOf(id)}/${agent}:${key}`, agent, ...(main ? { main } : {}),
    place: person ? { kind: 'person', id: `${sourceIdOf(id)}/${person}`, name: person } : { kind: 'none' },
  } as Item);
  const entitlement: Entitlement = { isPro: false, graceUntil: null, now: 100, freeConnectionId: 'free' };
  const roster = [group('free', 'openclaw'), group('other', 'openclaw')];
  const inputs = { loading: false, entitlement, canAdd: false, roster, manualSessions: [{ connectionId: 'free', agentId: 'main', key: 'made-here' }] };
  const levels = (access: Access) => [
    row('free', 'openclaw', 'main', 'agent:main:main', true),
    row('free', 'openclaw', 'main', 'made-here'),
    row('free', 'openclaw', 'main', 'from-telegram'),
    row('free', 'openclaw', 'second', 'agent:second:main', true),
    row('other', 'openclaw', 'main', 'agent:main:main', true),
  ].map((item) => levelOf(access, item));

  it('is one Agent on one computer: its main conversation and those made here, two messages of the others', () => {
    expect(levels(accessOf(inputs))).toEqual(['open', 'open', 'preview', 'locked', 'locked']);
    expect(levels(accessOf({ ...inputs, entitlement: { ...entitlement, isPro: true } }))).toEqual(Array(5).fill('open'));
    const grace = accessOf({ ...inputs, entitlement: { ...entitlement, graceUntil: 200 } });
    expect([levels(grace), grace.graceUntil]).toEqual([Array(5).fill('open'), 200]);
    expect(levels(accessOf({ ...inputs, loading: true }))).toEqual(Array(5).fill('open'));
  });

  it('is every conversation of a coding Agent', () => {
    for (const agent of ['pi', 'codex', 'claude-code', 'deepseek-harness'] as const) {
      const access = accessOf({ ...inputs, roster: [group('free', agent), group('other', agent)] });
      expect([levelOf(access, row('free', agent, null, 'any')), levelOf(access, row('other', agent, null, 'any'))]).toEqual(['open', 'locked']);
    }
  });
});
