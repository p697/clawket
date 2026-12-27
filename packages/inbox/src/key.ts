/**
 * The only code that builds or splits keys. The page holds `source/agent:session`, a source sees
 * `agent:session`. A session is opaque and may contain `/` and `:`, so only the first of each separates.
 */
const SOURCE = /^[a-z0-9]{1,24}$/;
const AGENT = /^[a-z][a-z0-9-]{0,39}$/;

export const isSourceId = (value: string): boolean => SOURCE.test(value);

function digestId(prefix: 'l' | 'c', sha256: Uint8Array): string {
  if (sha256.length !== 32) throw new TypeError('Not a SHA-256 digest');
  const hex = Array.from(sha256.subarray(0, 8), (byte) => byte.toString(16).padStart(2, '0'));
  return prefix + hex.join('');
}

/** Source id of a linked computer. `sha256` is the digest of its 32-byte public key. */
export const linkSource = (sha256: Uint8Array): string => digestId('l', sha256);

/** Source id of a 3.x connection. `sha256` is the digest of the connection id in UTF-8. */
export const connectionSource = (sha256: Uint8Array): string => digestId('c', sha256);

export function innerKey(agent: string, session: string): string {
  if (!AGENT.test(agent) || !session) throw new TypeError('Invalid conversation key');
  return `${agent}:${session}`;
}

export function splitInner(key: string): { agent: string; session: string } | undefined {
  const at = key.indexOf(':');
  if (at < 0) return undefined;
  const agent = key.slice(0, at);
  const session = key.slice(at + 1);
  return AGENT.test(agent) && session ? { agent, session } : undefined;
}

export function itemKey(source: string, inner: string): string {
  if (!SOURCE.test(source) || !splitInner(inner)) throw new TypeError('Invalid conversation key');
  return `${source}/${inner}`;
}

export function splitKey(
  key: string,
): { source: string; inner: string; agent: string; session: string } | undefined {
  const scoped = splitScoped(key);
  const parts = scoped && splitInner(scoped.id);
  return parts ? { source: scoped.source, inner: scoped.id, ...parts } : undefined;
}

/** Any other id from a source, such as a project, member, seat or file, as the page keeps it. */
export function scopedId(source: string, id: string): string {
  if (!SOURCE.test(source) || !id) throw new TypeError('Invalid scoped id');
  return `${source}/${id}`;
}

export function splitScoped(value: string): { source: string; id: string } | undefined {
  const at = value.indexOf('/');
  if (at < 0) return undefined;
  const source = value.slice(0, at);
  const id = value.slice(at + 1);
  return SOURCE.test(source) && id ? { source, id } : undefined;
}

/** An unsent first message belongs to the chosen Agent before it has a conversation key. */
export function sourceOfEcho({ key, create }: { key?: string; create?: { agent: string } }): string | undefined {
  return key !== undefined ? splitKey(key)?.source : create && splitScoped(create.agent)?.source;
}
