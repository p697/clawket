import { hmacSha256Hex, isSecurePairingSecretConfigured, sha256Hex, type PairingFailure } from '@clawket/shared';
import type { RegistryBackend } from './backend-policy';

const REMEMBER_ENDED_CODE_SEC = 24 * 60 * 60;
const ATTEMPT_WINDOW_MS = 10 * 60 * 1000;

const fateKey = (lookup: string) => `pair-code-fate:${lookup}`;

export function expirationTtlSeconds(expiresAt: string): number {
  return Math.max(60, Math.ceil((Date.parse(expiresAt) - Date.now()) / 1000));
}

/**
 * Remembers for a day that a code existed, so a late one can be called expired
 * or used instead of unknown. Holds a time or one fixed word: never the payload,
 * the computer or a client, and it cannot be claimed. Losing one only costs the
 * explanation, so a failed write never fails the pairing it belongs to.
 */
export async function rememberCodes(kv: KVNamespace, lookups: string[], expiresAt: string): Promise<void> {
  const expirationTtl = expirationTtlSeconds(expiresAt) + REMEMBER_ENDED_CODE_SEC;
  await Promise.allSettled(lookups.map(lookup => kv.put(fateKey(lookup), expiresAt, { expirationTtl })));
}

/** A replaced code counts as expired: the computer shows a newer one. */
export async function endCodes(kv: KVNamespace, lookups: string[], fate: 'used' | 'expired'): Promise<void> {
  await Promise.allSettled(lookups.map(lookup => kv.put(fateKey(lookup), fate, { expirationTtl: REMEMBER_ENDED_CODE_SEC })));
}

export async function readCodeFate(kv: KVNamespace, lookup: string): Promise<'used' | 'expired' | null> {
  // Released clients act on the status and code, so a failed read may cost the reason but never turn into a 500.
  const fate = await kv.get(fateKey(lookup)).catch(() => null);
  if (fate === 'used' || fate === 'expired') return fate;
  return fate && Date.parse(fate) <= Date.now() ? 'expired' : null;
}

export async function consumeAttempt(kv: KVNamespace, request: Request, max: number): Promise<boolean> {
  const source = request.headers.get('cf-connecting-ip')?.trim()
    || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    || 'unknown';
  const key = `pair-session-attempt:${await sha256Hex(source)}:${Math.floor(Date.now() / ATTEMPT_WINDOW_MS)}`;
  const current = Number.parseInt(await kv.get(key) ?? '0', 10) || 0;
  if (current >= max) return true;
  await kv.put(key, String(current + 1), { expirationTtl: 20 * 60 });
  return false;
}

export type CodeIndexEnv = {
  /** Shared by the Registries of one environment; holds only which backend a live code belongs to. */
  PAIR_CODE_INDEX?: KVNamespace;
  PAIR_CODE_INDEX_SECRET?: string;
};

function openIndex(env: CodeIndexEnv): { kv: KVNamespace; key: (codeHash: string) => Promise<string> } | null {
  const secret = env.PAIR_CODE_INDEX_SECRET?.trim() ?? '';
  // Six digits cannot hide behind a plain hash, so without a secret there is no index.
  if (!env.PAIR_CODE_INDEX || !isSecurePairingSecretConfigured(secret)) return null;
  return {
    kv: env.PAIR_CODE_INDEX,
    key: async codeHash => `pair-code-backend:${await hmacSha256Hex(secret, `clawket-code-index-v1:${codeHash}`)}`,
  };
}

/** `codeHash` is SHA-256 of the code as people type it, the same for every backend. */
export async function indexCode(
  env: CodeIndexEnv, backend: RegistryBackend, codeHash: string, expiresAt: string,
): Promise<void> {
  const index = openIndex(env);
  if (!index) return;
  try {
    await index.kv.put(await index.key(codeHash), backend, { expirationTtl: expirationTtlSeconds(expiresAt) });
  } catch { /* The code itself still works; only the hint is missing. */ }
}

/**
 * Explains a code this Registry does not have. The shared index has one attempt
 * budget for all backends, so asking seven Registries does not buy seven times
 * the guesses. When the index cannot answer, no reason is given at all.
 */
export async function explainUnknownCode(
  env: CodeIndexEnv, backend: RegistryBackend, codeHash: string, request: Request, maxAttempts: number,
): Promise<PairingFailure | undefined> {
  const index = openIndex(env);
  if (!index) return undefined;
  try {
    if (await consumeAttempt(index.kv, request, maxAttempts)) return undefined;
    const owner = await index.kv.get(await index.key(codeHash));
    if (!owner) return { reason: 'not_found' };
    // This Registry's own code, not visible in this location yet.
    return owner === backend ? undefined : { reason: 'other_backend', backend: owner };
  } catch {
    return undefined;
  }
}
