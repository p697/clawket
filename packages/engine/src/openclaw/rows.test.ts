import { expect, it } from 'vitest';
import { rosterOf, rowsOf } from './rows';

it('marks only the configured default member regardless of order or display name', () => {
  expect(rosterOf({
    defaultId: 'custom', agents: [{ id: 'main', name: 'Work' }, { id: 'custom', name: 'Personal' }],
  }).members).toEqual([{ id: 'main', name: 'Work' }, { id: 'custom', name: 'Personal', main: true }]);
  expect(rosterOf({ defaultId: 'gone', agents: [{ id: 'work' }] }).members).toEqual([{ id: 'work', name: 'work' }]);
  expect(rosterOf({}).members).toEqual([{ id: 'main', name: 'OpenClaw', main: true }]);
});

it('keeps the default assistant and each standing chat independent on upgrade', () => {
  const roster = rosterOf({
    defaultId: 'custom', mainKey: 'home', agents: [{ id: 'main' }, { id: 'custom' }],
  });
  const rows = rowsOf([{ key: 'agent:custom:main' }, { key: 'agent:main:home' }], roster, {});
  expect(rows.filter(row => row.main).map(row => row.session)).toEqual(['agent:main:home', 'agent:custom:home']);
  expect(rows[0].person).toBe('custom');
  expect(rows[0].main).toBeUndefined();
  expect(roster.members.filter(m => 'main' in m).map(m => m.id)).toEqual(['custom']);
});
