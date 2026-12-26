import type { Project } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { chooseProject, everyone, initial, which } from '../../src/create/recipients';
import { computer, FULL, hostOf, item, page, pass, useClock } from './bench';

useClock();

describe('the recipient of a new conversation', () => {
  it('uses scoped ids for equal names, never counts jobs and keeps disconnected seats under More', async () => {
    const can = { create: true, conv: true } as const;
    const studio = computer('desk', [item('codex:1'), item('claude-code:2', { job: true }), item('claude-code:3', { job: true })], { host: { can } });
    const laptop = computer('bag', [item('claude-code:1'), item('claude-code:2')], { host: { can, name: 'Laptop' } });
    const { store } = await page([studio, laptop]);
    const ranked = () => everyone(store.now().seats, FULL);
    const all = ranked();
    expect(all.map(({ token, count }) => [token, count])).toEqual([
      ['bag/claude-code', 2], ['desk/codex', 1], ['desk/claude-code', 0], ['bag/codex', 0],
    ]);
    expect(which(all[0]!, all)).toBe('Laptop');
    expect(initial(all, 'bag/claude-code', { agent: 'codex', tapped: true }).who?.token).toBe('desk/codex');
    laptop.fall();
    await pass();
    expect(initial(ranked(), 'bag/claude-code', { tapped: true }).who?.token).toBe('desk/codex');
    expect(ranked().at(-1)?.online).toBe(false);
  });

  it('opens the free assistant, but a grant for a single session cannot create one elsewhere', async () => {
    const agent = { ...hostOf().agents[0]!, id: 'openclaw', place: 'person' as const, members: [
      { id: 'a', name: 'Helper' }, { id: 'b', name: 'Reader' },
    ] };
    const { store } = await page([computer('desk', [], { host: { can: { create: true }, agents: [agent] } })]);
    const all = everyone(store.now().seats, {
      full: false, canAdd: false, rules: [
        { source: 'desk', person: 'desk/a', main: true, level: 'open' },
        { source: 'desk', person: 'desk/a', level: 'preview' },
        { source: 'desk', person: 'desk/b', keys: ['desk/openclaw:x'], level: 'open' },
      ],
    });
    expect(all.map(({ token, locked }) => [token, locked])).toEqual([['desk/openclaw/a', false], ['desk/openclaw/b', true]]);
  });

  it('moves a project only by a confirmed repository and never guesses between two checkouts', () => {
    const from = { tapped: true };
    const original: Project = { id: 'desk/shop', name: 'Shop', path: '/project', repo: 'one', at: 1 };
    const same = { ...original, id: 'bag/shop', path: '/checkout' };
    const other = { ...same, id: 'bag/other', repo: 'two' };
    expect(chooseProject([same], from, undefined, original)).toBe(same);
    expect(chooseProject([other], from, undefined, original)).toBeUndefined();
    expect(chooseProject([same, { ...same, id: 'bag/second' }], from, undefined, original)).toBeUndefined();
    expect(chooseProject([same, other], from, other.id)).toBe(other);
    expect(chooseProject([same, other], from, same.id, null)).toBeUndefined();
  });
});
