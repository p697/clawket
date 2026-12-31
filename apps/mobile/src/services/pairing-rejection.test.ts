import { pairingRejectionOf, readPairingRejection, withPairingRejection } from './pairing-rejection';

it('reads an optional reason beside the unchanged error code', () => {
  expect(readPairingRejection({ error: { code: 'PAIRING_SESSION_NOT_FOUND', reason: 'used' } })).toEqual({ reason: 'used' });
  expect(readPairingRejection({ error: { code: 'X' }, reason: 'expired' })).toEqual({ reason: 'expired' });
  expect(readPairingRejection({ error: { reason: 'other_backend', backend: 'codex' } })).toEqual({ reason: 'other_backend', backendKind: 'codex' });
});

it('explains nothing it was not told', () => {
  for (const body of [null, 'text', {}, { error: 'no' }, { error: { code: 'PAIRING_SESSION_NOT_FOUND' } }, { error: { reason: 'new' } },
    { error: { reason: 'other_backend' } }, { error: { reason: 'other_backend', backend: 'unknown' } }]) {
    expect(readPairingRejection(body)).toBeUndefined();
  }
  expect(readPairingRejection({ error: { code: 'ACCESS_CODE_EXPIRED' } })).toEqual({ reason: 'expired' });
  expect(readPairingRejection({ error: { code: 'ACCESS_CODE_REQUIRED' } })).toEqual({ reason: 'used' });
});

it('travels on the error without changing it', () => {
  const error = new TypeError('same');
  expect(withPairingRejection(error, { error: { reason: 'expired' } })).toBe(error);
  expect(pairingRejectionOf(error)).toEqual({ reason: 'expired' });
  expect(pairingRejectionOf(withPairingRejection(new Error('x'), {}))).toBeUndefined();
  expect(pairingRejectionOf('x')).toBeUndefined();
});
