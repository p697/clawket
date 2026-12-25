import { existsSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { codexHome, rolloutBytes } from './resume-settings.js';

type Thread = { id: string; path?: string | null };
/** What native answers to `thread/items/list` and, by turn ID, to `thread/turns/list`. */
export interface CodexHistoryHead {
  data: Array<{ turnId: string; item: any; startedAtMs: number | null; completedAtMs: number | null }>;
  nextCursor: string | null;
  turns: Map<string, { id: string; status: string; error: unknown; startedAt: number | null; completedAt: number | null }>;
}

const INDEX = 'thread_history_1.sqlite';
/** Its layouts whose pages were compared with native's own answers (`history-tail.integration.test.ts`): Codex 0.177 and 0.180. */
const COMPARED_LAYOUTS = new Set([10, 11]);
/** Native refuses to send much larger pages; the caller then asks it for smaller ones. */
const MAX_PAGE_BYTES = 16 * 1024 * 1024;
const loadNodeBuiltin = createRequire(import.meta.url);

/**
 * Whether native can show a conversation completely without loading it. It answers history requests from an index that
 * its writers keep; after a conversation was written without one, the answer is empty or ends early until native loads
 * the conversation. The index is complete when it covers every byte of the conversation's file.
 */
export async function codexHistoryIndexed(thread: Thread, env?: NodeJS.ProcessEnv): Promise<boolean> {
  return await readIndex(thread, env, () => true) ?? false;
}

/** The newest history page as native would answer it, from files alone; undefined unless it is certainly the same. */
export function codexHistoryHead(thread: Thread, limit: number, env?: NodeJS.ProcessEnv): Promise<CodexHistoryHead | undefined> {
  return readIndex(thread, env, index => {
    if (!COMPARED_LAYOUTS.has(Number(index.prepare('SELECT max(version) AS version FROM _sqlx_migrations').get()?.version))) return undefined;
    const page = 'FROM thread_items WHERE thread_id = ? ORDER BY rollout_ordinal DESC LIMIT ?';
    const size = index.prepare(`SELECT sum(length(item_json)) AS size FROM (SELECT item_json ${page})`).get(thread.id, limit)?.size;
    if (Number(size) > MAX_PAGE_BYTES) return undefined;
    // One more row than asked for tells whether an older page exists.
    const rows = index.prepare(`SELECT turn_id, rollout_ordinal, item_json, started_at_ms, completed_at_ms ${page}`).all(thread.id, limit + 1) as any[];
    const more = rows.length > limit, turns: CodexHistoryHead['turns'] = new Map();
    if (more) rows.pop();
    const turn = index.prepare('SELECT status, error_json, started_at, completed_at FROM thread_turns WHERE thread_id = ? AND turn_id = ?');
    for (const id of new Set<string>(rows.map(row => row.turn_id))) {
      const row = turn.get(thread.id, id) as any;
      if (!row) return undefined;
      // Native says the same of an unfinished turn in a conversation it has not loaded.
      turns.set(id, { id, status: row.status === 'inProgress' ? 'interrupted' : row.status, error: row.error_json && JSON.parse(row.error_json), startedAt: row.started_at, completedAt: row.completed_at });
    }
    return { turns, data: rows.map(row => ({ turnId: row.turn_id, item: JSON.parse(row.item_json), startedAtMs: row.started_at_ms, completedAtMs: row.completed_at_ms })),
      nextCursor: more ? JSON.stringify({ requestedThreadId: thread.id, rolloutOrdinal: rows.at(-1).rollout_ordinal, includeAnchor: false, scope: { kind: 'itemsByCreatedAtOrdinal' } }) : null };
  });
}

async function readIndex<T>(thread: Thread, env: NodeJS.ProcessEnv | undefined, read: (index: DatabaseSync) => T | undefined): Promise<T | undefined> {
  try {
    const path = join(await realpath(codexHome(env)), INDEX);
    if (!existsSync(path)) return undefined;
    // A database nobody has open is read as it lies, because SQLite would otherwise add two files to Codex's folder.
    const [log, shared] = [`${path}-wal`, `${path}-shm`].map(file => existsSync(file));
    if (log !== shared) return undefined;
    const still = pathToFileURL(path); still.search = '?immutable=1';
    // Since Node 22.5; the CLI also runs on older ones. A bundler would drop the prefix of an import.
    const { DatabaseSync } = loadNodeBuiltin('node:sqlite') as typeof import('node:sqlite');
    const index = new DatabaseSync(log ? path : still, { readOnly: true });
    let covered: unknown, result: T | undefined;
    try {
      index.exec('BEGIN');
      covered = index.prepare('SELECT next_rollout_byte_offset AS covered FROM thread_history_projection_state WHERE thread_id = ?').get(thread.id)?.covered;
      result = covered === undefined ? undefined : read(index);
    } finally { index.close(); }
    // Measured last: what was written since then makes the file longer than what was read.
    if (result === undefined || covered !== await rolloutBytes(thread, env) || (!log && existsSync(`${path}-wal`))) return undefined;
    return result;
  } catch { return undefined; }
}
