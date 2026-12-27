import { expect, it } from 'vitest';
import { permissionModes } from './permission-modes';

it('orders only known reported modes, with one explicit full access choice', () => {
  expect(permissionModes({
    mode: 'custom', available: true, availableModes: ['full-access', 'future', 'full-access', 'read-only'],
  })).toEqual({ now: 'custom', modes: [
    { id: 'read-only', name: { say: 'ask.readOnly' } },
    { id: 'full-access', name: { say: 'ask.fullAccess' }, full: true },
  ] });
});

it('keeps a pending choice unconfirmed, even after reading a previous value', () => {
  const state = { available: true, mode: 'workspace', requiresConfirmation: true, unencryptedTransport: true };
  expect(permissionModes(state)).toEqual({ modes: [], unencrypted: true, requiresConfirmation: true });
  expect(permissionModes(state, true).modes.map(m => m.id)).toEqual(['read-only', 'workspace', 'full-access']);
  expect(permissionModes({ ...state, availableModes: [] }, true).modes).toEqual([]);
  expect(permissionModes({ ...state, available: false }, true).modes).toEqual([]);
  expect(permissionModes({ available: true, mode: 'future' }).now).toBeUndefined();
});
