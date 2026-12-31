import type { Source, SourceEvent } from '@clawket/inbox';
import { homeItem } from '../screens/Roster/home-fixture';
import { Assistants } from './assistants';

function fakeSource() {
  const listeners = new Set<(event: SourceEvent) => void>();
  const source = {
    on: (listener: (event: SourceEvent) => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    start: jest.fn(), stop: jest.fn(), front: jest.fn(),
  };
  return { source: source as unknown as Source, spies: source, listeners, tell: (event: unknown) => { for (const listen of listeners) listen(event as SourceEvent); } };
}

test('follows the conversations of a connection, keeps them while it is away and stops with it', () => {
  const assistants = new Assistants();
  const changed = jest.fn();
  assistants.subscribe(changed);
  const one = fakeSource();
  assistants.use(new Map([['one', one.source]]));
  expect(one.spies.start).toHaveBeenCalledTimes(1);
  expect(assistants.now().get('one')).toEqual({ items: [], down: 'starting' });

  const a = homeItem('a'), b = homeItem('b');
  one.tell({ t: 'up' });
  one.tell({ t: 'items', items: [a] });
  one.tell({ t: 'item', item: b });
  one.tell({ t: 'item', item: { ...a, state: 'ask' } });
  expect(assistants.now().get('one')).toEqual({ items: [{ ...a, state: 'ask' }, b] });
  one.tell({ t: 'gone', key: b.key });
  one.tell({ t: 'down', why: 'away' });
  expect(assistants.now().get('one')).toEqual({ items: [{ ...a, state: 'ask' }], down: 'away' });

  changed.mockClear();
  one.tell({ t: 'something-newer' });
  assistants.use(new Map([['one', one.source]]));
  expect(changed).not.toHaveBeenCalled();
  expect(one.spies.start).toHaveBeenCalledTimes(1);

  assistants.front(false);
  const two = fakeSource();
  assistants.use(new Map([['two', two.source]]));
  expect(one.spies.stop).toHaveBeenCalledTimes(1);
  expect(one.listeners.size).toBe(0);
  expect(two.spies.front).toHaveBeenCalledWith(false);
  expect([...assistants.now().keys()]).toEqual(['two']);
});
