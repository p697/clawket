import { expect, it } from 'vitest';
import { rosterOf } from './rows';

it('marks only the configured default member regardless of order or display name', () => {
  expect(rosterOf({
    defaultId: 'custom', agents: [{ id: 'main', name: 'Work' }, { id: 'custom', name: 'Personal' }],
  }).members).toEqual([{ id: 'main', name: 'Work' }, { id: 'custom', name: 'Personal', main: true }]);
  expect(rosterOf({ defaultId: 'gone', agents: [{ id: 'work' }] }).members).toEqual([{ id: 'work', name: 'work' }]);
  expect(rosterOf({}).members).toEqual([{ id: 'main', name: 'OpenClaw', main: true }]);
});
