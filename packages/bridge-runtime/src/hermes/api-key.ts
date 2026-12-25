import { createHash } from 'node:crypto';
import { normalizeHttpBase } from './internal.js';

/**
 * The API key of a gateway Clawket starts, derived from a saved Bridge token.
 * It is separate from that token and bound to one API and Hermes home, so the
 * gateway can outlive the process that started it without losing its key.
 */
export function hermesApiKey(input: { bridgeToken: string; apiBaseUrl: string; hermesHomePath: string }): string {
  return createHash('sha256').update(JSON.stringify([
    'clawket-hermes-api-v1', input.bridgeToken, normalizeHttpBase(input.apiBaseUrl), input.hermesHomePath,
  ])).digest('hex');
}
