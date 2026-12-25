import { RuntimeSettingsStatus } from './runtime-settings-status';

it('never lets an older read confirm a newer setting write', () => {
  const state = new RuntimeSettingsStatus();
  const old = state.begin('computer', 'thread');
  const current = state.begin('computer', 'thread');
  state.confirm('computer', 'thread', old);
  expect(state.version('computer', 'thread')).toBe(current);
  state.confirm('computer', 'thread', current);
  expect(state.version('computer', 'thread')).toBeUndefined();
});

it('bounds admission without evicting uncertainty and releases removed connections', () => {
  const state = new RuntimeSettingsStatus(2);
  const first = state.begin('one', 'thread');
  state.begin('two', 'thread');
  expect(() => state.begin('three', 'thread')).toThrow('unconfirmed settings');
  expect(state.version('one', 'thread')).toBe(first);
  state.clearConnection('two');
  expect(() => state.begin('three', 'thread')).not.toThrow();
  expect(state.version('one', 'thread')).toBe(first);
  state.confirm('one', 'other-thread', first);
  expect(state.version('one', 'thread')).toBe(first);
});

it('retains a required permission choice across reads and writes until the current native revision explicitly confirms it', () => {
  const state = new RuntimeSettingsStatus();
  state.requirePermissions('computer', 'thread');
  const first = state.version('computer', 'thread');
  state.requirePermissions('computer', 'thread');
  expect(state.version('computer', 'thread')).toBe(first);
  state.confirm('computer', 'thread', first);
  expect(state.requiresPermissions('computer', 'thread')).toBe(true);
  const write = state.begin('computer', 'thread');
  state.confirm('computer', 'thread', first, true);
  state.confirm('computer', 'thread', write);
  expect(state.requiresPermissions('computer', 'thread')).toBe(true);
  state.confirm('computer', 'thread', write, true);
  expect(state.version('computer', 'thread')).toBeUndefined();
  expect(state.requiresPermissions('computer', 'thread')).toBe(false);
});

it('counts for every conversation of a connection where one selection answers them all', () => {
  const status = new RuntimeSettingsStatus();
  const told = (revision: number | undefined) => status.told('c', 'two', {}, { isShared: true, revision, sessionPermissions: false });
  status.begin('other', 'one');
  expect(status.version('c', 'two', true)).toBeUndefined();
  const one = status.begin('c', 'one');
  expect([status.version('c', 'two', true), status.version('c', 'two')]).toEqual([one, undefined]);
  // A change that began after the read did is not over with it.
  const three = status.begin('c', 'three');
  told(one);
  expect([status.version('c', 'one'), status.version('c', 'two', true)]).toEqual([undefined, three]);
  told(undefined);
  expect(status.version('c', 'three')).toBe(three);
  told(three);
  expect([status.version('c', 'two', true), status.version('other', 'one')]).toEqual([undefined, 1]);
});

it('is over once the computer names the settings, and not before', () => {
  const status = new RuntimeSettingsStatus();
  const permissions = { mode: 'ask', scope: 'session', available: true } as never;
  const told = (permission: object | undefined, sessionPermissions = true) => status.told('c', 's', { permissions: permission as never }, {
    revision: status.version('c', 's'), sessionPermissions,
  });
  status.begin('c', 's');
  expect([told(undefined), status.version('c', 's')]).toEqual(['unknown', 1]);
  expect([told({ ...(permissions as object), requiresConfirmation: true }), status.requiresPermissions('c', 's')]).toEqual(['required', true]);
  // An answer that says nothing of having to choose again does not lift that.
  expect([told(permissions), status.requiresPermissions('c', 's')]).toEqual(['told', true]);
  expect([told({ ...(permissions as object), requiresConfirmation: false }), status.version('c', 's')]).toEqual(['told', undefined]);
  status.begin('c', 's');
  expect([told(undefined, false), status.version('c', 's')]).toEqual(['told', undefined]);
});
