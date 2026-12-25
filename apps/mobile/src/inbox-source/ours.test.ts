import type { SessionDescriptor } from '@clawket/agent-protocol';

import { session } from '../connection/__fixtures__/live-connections';
import type { RosterConnectionGroup } from '../connection';
import { Ours } from './ours';

const T0 = 1_800_000_000_000;
const talk = (key: string, updatedAt = T0) => session('alpha', { key, kind: 'direct', updatedAt } as Partial<SessionDescriptor>);
const listed = (syncedAt: number, ...sessions: SessionDescriptor[]) => (
  { syncedAt, agents: [{ agent: { agentId: 'main' }, sessions }, { agent: { agentId: 'other' }, sessions: [] }] }) as unknown as RosterConnectionGroup;
const keys = (group: RosterConnectionGroup) => group.agents.map(({ sessions }) => sessions.map(({ key }) => key).join(' '));

describe('what this phone did to the list', () => {
  it('shows a new conversation once, before and after the computer lists it', () => {
    const ours = new Ours();
    ours.add(talk('new'), T0);
    expect(keys(ours.read(listed(T0 - 1, talk('a'))))).toEqual(['new a', '']);
    // Asked for before it was made, told afterwards.
    expect(keys(ours.read(listed(T0 + 5_000, talk('a'))))).toEqual(['new a', '']);
    expect(keys(ours.read(listed(T0 + 6_000, talk('a'), talk('new'))))).toEqual(['a new', '']);
    // The computer has it, so what it says from now on is so.
    expect(keys(ours.read(listed(T0 + 7_000, talk('a'))))).toEqual(['a', '']);
  });

  it('lets go of one the computer never lists', () => {
    const ours = new Ours();
    ours.add(talk('new'), T0);
    expect(keys(ours.read(listed(T0 + 29_999)))).toEqual(['new', '']);
    expect(keys(ours.read(listed(T0 + 30_000)))).toEqual(['', '']);
  });

  it('hides a removed one until something newer happens in it', () => {
    const ours = new Ours();
    ours.remove('a', T0 + 10);
    expect(keys(ours.read(listed(T0 + 20, talk('a'), talk('b'))))).toEqual(['b', '']);
    expect(keys(ours.read(listed(T0 + 90_000, talk('a'), talk('b'))))).toEqual(['b', '']);
    expect(keys(ours.read(listed(T0 + 91_000, talk('a', T0 + 90_500), talk('b'))))).toEqual(['a b', '']);
  });

  it('removes one it has just made', () => {
    const ours = new Ours();
    ours.add(talk('new'), T0);
    ours.remove('new', T0 + 10);
    expect(keys(ours.read(listed(T0 + 20)))).toEqual(['', '']);
  });

  it('is the same object while nothing changed, and the list itself where it did nothing', () => {
    const ours = new Ours();
    const group = listed(T0, talk('a'));
    expect(ours.read(group)).toBe(group);
    ours.add(talk('new'), T0);
    const read = ours.read(group);
    expect(read).not.toBe(group);
    expect(ours.read(group)).toBe(read);
  });
});
