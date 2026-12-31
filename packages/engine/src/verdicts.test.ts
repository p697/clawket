import { expect, it } from 'vitest';
import type { Backend, Last } from './backend';
import { Verdicts } from './verdicts';

it('waits for the history where a channel may have told the user already, and nowhere else', async () => {
  const verdicts = new Verdicts();
  let last: Last = { is: 'reply', text: 'On time', elsewhere: true };
  let reads = 0;
  const backend = { last: async () => { reads += 1; return last; } } as unknown as Backend;
  const read = (at: number) => verdicts.read(backend, [{ key: 'a', session: 'a', at }], () => {});

  verdicts.tell('a', { reply: 'On time' });
  expect([verdicts.fresh('a', 1), verdicts.elsewhere('a')]).toEqual([true, false]);
  await read(1);
  expect(reads).toBe(0);

  verdicts.tell('a', { reply: 'On time' }, true);
  expect([verdicts.get('a')?.state, verdicts.fresh('a', 2)]).toEqual(['done', false]);
  await read(2);
  expect([reads, verdicts.fresh('a', 2), verdicts.elsewhere('a')]).toEqual([1, true, true]);
  await read(2);
  expect(reads).toBe(1);

  last = { is: 'reply', text: 'Ten minutes late' };
  await read(3);
  expect(verdicts.elsewhere('a')).toBe(false);
});
