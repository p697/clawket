import { levelOf, type Access, type Item, type Kept } from '@clawket/inbox';
import {
  createInitialProEntitlementState, reconcileProEntitlementState, resolveFreeConnectionSwitch,
} from '../services/pro-entitlement-storage';
import { slotId, unitsOf, withLinks, type Unit } from './slots';

const source = 'l0123456789abcdef';
const empty: Access = { full: false, canAdd: true, rules: [] };
const row = (agent: string, at: number, member?: string): Item => ({
  key: source + '/' + agent + ':work', agent, at, title: 'Task', state: 'done', line: '',
  place: member ? { kind: 'person', id: source + '/' + member, name: member } : { kind: 'none' },
  pinned: false, unread: false, mine: false,
});
const coding: Unit = { source, agent: 'codex', at: 18, replaces: [] };
const assistant: Unit = { source, agent: 'openclaw', at: 15, person: source + '/work', replaces: ['matching'] };
const units = [coding, assistant];

it('chooses the last active product on the first full list and respects the actual default member', () => {
  const list = {
    host: {
      agents: [
        { id: 'openclaw', place: 'person', members: [{ id: source + '/main' }, { id: source + '/work', main: true }] },
        { id: 'codex', place: 'project' },
      ], replaces: [{ fp: 'matching', agent: 'openclaw' }],
    },
    items: [row('openclaw', 15), row('codex', 18)],
  } as unknown as Kept['lists'][string];
  expect(unitsOf(source, list)).toEqual(units);
  expect(unitsOf('here', list)).toEqual([]);
  const access = withLinks(empty, slotId(assistant), units, new Map());
  expect(levelOf(access, row('openclaw', 3, 'work'))).toBe('preview');
  expect(levelOf(access, { ...row('openclaw', 4, 'work'), main: true })).toBe('open');
  expect(levelOf(access, { ...row('openclaw', 5, 'main'), main: true })).toBe('locked');
  expect(levelOf(access, row('codex', 6))).toBe('locked');
});

it('inherits only a successful replacement, retaining manual conversations and the old lookup', () => {
  const legacy: Access = { ...empty, rules: [
    { source: 'cold', person: 'cold/work', keys: ['cold/openclaw:work'], level: 'open' },
    { source: 'cold', person: 'cold/work', level: 'preview' },
  ] };
  const item = row('openclaw', 3, 'work');
  expect(levelOf(withLinks(legacy, 'old', units, new Map()), item)).toBe('locked');
  const upgraded = withLinks(legacy, 'old', units, new Map([['cold', 'matching']]));
  expect(levelOf(upgraded, item)).toBe('open');
  expect(levelOf(upgraded, { ...item, key: source + '/openclaw:other' })).toBe('preview');
  expect(levelOf(upgraded, row('codex', 4))).toBe('locked');
  expect(upgraded.rules.slice(0, 2)).toEqual(legacy.rules);
  expect(withLinks({ ...empty, full: true }, 'old', units, new Map()).full).toBe(true);
});

it('uses the existing secure free choice and 24-hour cooldown across both paths', () => {
  const input = { isPro: false, connectionIds: units.map(slotId), activeConnectionId: null, hasNonMainAgentSession: false, now: 1_000 };
  const initial = createInitialProEntitlementState(input);
  expect(initial.freeConnectionId).toBe(slotId(coding));
  expect(initial.lastFreeConnectionSwitchAt).toBeNull();
  expect(initial.graceUntil).toBeNull();
  const failed = { ...input, linksUnavailable: true, connectionIds: ['old'] };
  expect(reconcileProEntitlementState(initial, failed)).toBe(initial);
  expect(reconcileProEntitlementState(initial, { ...failed, linksUnavailable: false }).freeConnectionId).toBe('old');
  const both = { ...input, connectionIds: ['old', ...input.connectionIds] };
  const changed = resolveFreeConnectionSwitch(initial, { ...both, targetConnectionId: 'old' });
  if (!changed.ok) throw new Error('first switch must be free');
  const restored = reconcileProEntitlementState(changed.state, both);
  expect(restored.freeConnectionId).toBe('old');
  const again = { ...both, targetConnectionId: slotId(assistant) };
  expect(resolveFreeConnectionSwitch(restored, again)).toMatchObject({ ok: false, reason: 'cooldown' });
  expect(resolveFreeConnectionSwitch(restored, { ...again, now: input.now + 86_400_000 })).toMatchObject({ ok: true });
});

it('cannot widen access via duplicate link or assistant names', () => {
  const access = withLinks(empty, slotId(coding), units, new Map());
  expect(levelOf(access, row('codex', 3))).toBe('open');
  expect(levelOf(access, { ...row('codex', 3), key: 'other/codex:work' })).toBe('locked');
  const noDefault = withLinks(empty, slotId(assistant), [{ ...assistant, person: '' }], new Map());
  expect(levelOf(noDefault, { ...row('openclaw', 0, 'work'), main: true })).toBe('locked');
});
