/* Which conversations are work that an Agent handed to another run of its own, and not a person's. */

/** What a Gateway of OpenClaw says of a session. */
export interface OpenClawLineage {
  readonly key: string;
  readonly spawnedBy?: unknown;
  readonly category?: unknown;
}

const isNamed = (value: unknown): boolean => typeof value === 'string' && value.trim() !== '';

/**
 * As the Gateway itself tells them apart (`excludeSubagents` of `sessions.list`). `parentSessionKey` alone says
 * nothing: a new conversation names the main one there, and a copy the one it was made from. What an Agent
 * opened for the user (`dashboard:`), or somebody has put into a group, is a conversation like any other.
 */
export function isOpenClawSubAgent({ category, key, spawnedBy }: OpenClawLineage): boolean {
  if (/(?:^|:)subagent:/iu.test(key)) return true;
  return isNamed(spawnedBy) && !isNamed(category) && !/^(?:agent:[^:]+:)?dashboard:/iu.test(key);
}

/**
 * Hermes writes where a session comes from, and its Bridge passes that on as `channel`. An older
 * Hermes gave a sub-agent the source of its parent: there it cannot be told from a conversation, and is one.
 */
export const isHermesSubAgent = ({ channel }: { readonly channel?: unknown }): boolean => channel === 'subagent';
