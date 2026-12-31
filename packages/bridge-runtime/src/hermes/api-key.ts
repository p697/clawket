import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

/**
 * The key of a gateway the user runs with its API enabled. Hermes keeps it in its own `.env`,
 * and using it lets Clawket share that gateway instead of replacing it. Never log or display it.
 */
export function configuredHermesApiKey(hermesHomePath: string): string | null {
  let text: string;
  try { text = readFileSync(join(hermesHomePath, '.env'), 'utf8'); } catch { return null; }
  let key: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?API_SERVER_KEY\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const quoted = /^(["'])(.*)\1$/.exec(match[1]);
    // As in dotenv, the last assignment wins and only an unquoted value may carry a comment.
    key = (quoted ? quoted[2] : match[1].replace(/\s+#.*$/, '')).trim() || null;
  }
  return key;
}
