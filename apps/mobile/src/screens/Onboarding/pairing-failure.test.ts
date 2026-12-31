import { PairingValidationError } from '../../connection/pairing/pairing-validation';
import { withPairingRejection } from '../../services/pairing-rejection';
import { PairingSessionError } from '../../services/pairing-session';
import { resolvePairingFailure } from './pairing-failure';

jest.mock('../../connection', () => jest.requireActual('../../connection/pairing/pairing-validation'));

const session = (code: ConstructorParameters<typeof PairingSessionError>[0]) => new PairingSessionError(code, 'x');

it.each([
  [{ reason: 'not_found' }, { kind: 'not_found' }],
  [{ reason: 'expired' }, { kind: 'expired' }],
  [{ reason: 'used' }, { kind: 'used' }],
  [{ reason: 'other_backend', backend: 'hermes' }, { kind: 'other_backend', backendKind: 'hermes' }],
])('repeats the reason a Registry gives: %j', (error, expected) => {
  expect(resolvePairingFailure(withPairingRejection(session('PAIRING_SESSION_NOT_FOUND'), { error }), 'code')).toEqual({ ...expected, method: 'code' });
});

it('says only what is known when a Registry gives none', () => {
  expect(resolvePairingFailure(session('PAIRING_SESSION_NOT_FOUND'), 'code').kind).toBe('unrecognized');
  // A link names its Agent, so nothing is left but that it is spent.
  expect(resolvePairingFailure(session('PAIRING_SESSION_NOT_FOUND'), 'link').kind).toBe('expired');
  expect(resolvePairingFailure(new Error('Code is invalid or expired'), 'code').kind).toBe('unrecognized');
});

it.each([
  ['PAIRING_NETWORK_ERROR', 'network'], ['PAIRING_CODE_RATE_LIMITED', 'busy'], ['PAIRING_SESSION_EXPIRED', 'expired'],
  ['PAIRING_HANDSHAKE_TIMEOUT', 'computer'], ['PAIRING_HANDSHAKE_REJECTED', 'computer'], ['INVALID_PAIRING_LINK', 'broken_link'],
] as const)('%s reads as %s', (code, kind) => {
  expect(resolvePairingFailure(session(code), 'code').kind).toBe(kind);
});

it('sorts older errors by what a person can do about them', () => {
  expect(resolvePairingFailure({ code: 'rate_limited' }, 'code').kind).toBe('busy');
  expect(resolvePairingFailure({ code: 'bridge_offline' }, 'code').kind).toBe('computer');
  expect(resolvePairingFailure(new Error('Network request failed'), 'code').kind).toBe('network');
  expect(resolvePairingFailure(new Error('HTTP 500'), 'code').kind).toBe('server');
  expect(resolvePairingFailure(new PairingValidationError('preview_requires_debug_mode', 'x'), 'code').kind).toBe('preview');
});
