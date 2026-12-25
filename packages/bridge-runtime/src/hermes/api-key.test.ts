import { afterEach, expect, it, vi } from 'vitest';
import { hermesApiKey } from './api-key.js';
import { HermesLocalBridge } from './index.js';

afterEach(() => { vi.unstubAllEnvs(); });

// Computed outside this code from an invented token. A gateway keeps running across updates with
// the key it was started with, so another result here locks Clawket out of its own gateways.
const scope = { bridgeToken: 'invented-bridge-token', apiBaseUrl: 'http://127.0.0.1:8642', hermesHomePath: '/home/example/.hermes' };
const EXPECTED = 'f137d0bed9882f16c98c50adc8895bbe0a81d06882ba7083d23190bc14fe97d5';

it('derives the key released Bridges derive', () => {
  vi.stubEnv('CLAWKET_HERMES_API_KEY', '');
  expect(hermesApiKey(scope)).toBe(EXPECTED);
  expect(hermesApiKey({ ...scope, apiBaseUrl: `${scope.apiBaseUrl}/` })).toBe(EXPECTED);
  expect(new HermesLocalBridge(scope).apiKey).toBe(EXPECTED);
  expect(new Set([EXPECTED, hermesApiKey({ ...scope, bridgeToken: 'another' }), hermesApiKey({ ...scope, apiBaseUrl: 'http://127.0.0.1:8643' }),
    hermesApiKey({ ...scope, hermesHomePath: '/home/example/.hermes-work' })]).size).toBe(4);
});
