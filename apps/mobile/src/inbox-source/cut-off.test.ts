import type { SessionDescriptor } from '@clawket/agent-protocol';

import { agent, session } from '../connection/__fixtures__/live-connections';
import type { RosterConnectionGroup } from '../connection';
import { CutOff } from './cut-off';

const talks = (from: number, to: number): SessionDescriptor[] => Array.from({ length: to - from }, (_, index) => to - 1 - index)
  .map((n) => session('alpha', { key: `talk-${n}`, kind: 'direct', updatedAt: n }));
const group = (sessions: SessionDescriptor[], unread: string[] = []) => ({
  source: 'live', syncedAt: 1, agents: [{ agent: agent('alpha'), sessions, unreadSessionKeys: unread }],
}) as unknown as RosterConnectionGroup;
const kept = (whole: RosterConnectionGroup, listed: number) => whole.agents[0]!.sessions.slice(listed).map(({ key }) => key);

describe('what fell off the end of a full list', () => {
  it('stays until the computer lists it again, or a list that would have it does not', () => {
    const cutOff = new CutOff('openclaw');
    cutOff.read(group(talks(0, 200)), true);
    const next = cutOff.read(group(talks(2, 202)), true);
    expect(kept(next, 200)).toEqual(['talk-1', 'talk-0']);
    // A second look at the same list is the same.
    expect(kept(cutOff.read(group(talks(3, 203)), true), 200)).toEqual(['talk-2', 'talk-1', 'talk-0']);
    // Something was removed from the middle, so an older one is back.
    expect(kept(cutOff.read(group(talks(2, 203).filter(({ key }) => key !== 'talk-9')), true), 200)).toEqual(['talk-1', 'talk-0']);
    // Everything there is fits in the list now.
    expect(kept(cutOff.read(group(talks(100, 203)), true), 103)).toEqual([]);
    console.info('5 lists of one connection read');
  });

  it('says nothing of a run or a request, and stays unread until the user has seen it', () => {
    const cutOff = new CutOff('openclaw');
    const [last, ...rest] = talks(0, 200).reverse();
    cutOff.read(group([...rest.reverse(), { ...last!, hasActiveRun: true, attention: 'input' }], ['talk-0', 'talk-150']), true);
    const read = () => cutOff.read(group(talks(1, 201), ['talk-150']), true).agents[0]!;
    expect(read().sessions.at(-1)).toMatchObject({ key: 'talk-0', hasActiveRun: false, attention: null });
    expect(read().unreadSessionKeys).toEqual(['talk-150', 'talk-0']);
    cutOff.seen('talk-0');
    expect(read().unreadSessionKeys).toEqual(['talk-150']);
  });

  it('is one conversation for a schedule, and no sub-agent', () => {
    const cutOff = new CutOff('openclaw');
    const run = (n: number) => session('alpha', { key: `agent:main:cron:job:run:${n}`, kind: 'cron', updatedAt: n });
    const helper = session('alpha', { key: 'agent:main:subagent:1', kind: 'subagent', updatedAt: 0 });
    cutOff.read(group([...talks(10, 207), run(3), run(2), helper]), true);
    expect(kept(cutOff.read(group(talks(10, 210)), true), 200)).toEqual([run(3).key]);
    // Another run of it is listed, and stands for all of them.
    expect(kept(cutOff.read(group([run(300), ...talks(11, 210)]), true), 200)).toEqual(['talk-10']);
  });

  it('does not come back after the user removed it, unless the user takes it out again', () => {
    const cutOff = new CutOff('openclaw');
    cutOff.read(group(talks(0, 200)), true);
    cutOff.drop('talk-0');
    // The list of the computer is a moment behind.
    cutOff.read(group(talks(0, 200)), true);
    expect(kept(cutOff.read(group(talks(1, 201)), true), 200)).toEqual([]);
    cutOff.restore('talk-0');
    cutOff.read(group([...talks(1, 200), talks(0, 1)[0]!]), true);
    expect(kept(cutOff.read(group(talks(1, 201)), true), 200)).toEqual(['talk-0']);
  });

  it.each([['openclaw', ['talk-0']], ['hermes', ['talk-0']], ['codex', []], ['claude-code', []], ['pi', []], ['deepseek-harness', []]] as const)(
    'is gone where the list is whole, however long: %s', (backend, left) => {
      const cutOff = new CutOff(backend);
      cutOff.read(group(talks(0, 201)), true);
      expect(kept(cutOff.read(group(talks(1, 201)), true), 200)).toEqual(left);
    });

  it('goes by no saved list, and loses nothing to one', () => {
    const cutOff = new CutOff('openclaw');
    cutOff.read(group(talks(0, 200)), false);
    expect(kept(cutOff.read(group(talks(1, 201)), true), 200)).toEqual(['talk-0']);
    expect(kept(cutOff.read(group(talks(1, 201)), false), 200)).toEqual(['talk-0']);
    expect(kept(cutOff.read(group(talks(100, 201)), false), 101)).toEqual(['talk-0']);
  });
});
