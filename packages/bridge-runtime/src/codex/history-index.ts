import { existsSync } from 'node:fs';
import { readdir, realpath } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { codexHome, rolloutBytes, rolloutHead } from './resume-settings.js';

/** `short`: something written to the conversation is certainly missing from the index. `unknown`: nothing can be said. */
export type IndexedHistory = 'complete' | 'short' | 'unknown';
type Thread = { id: string; path: string };
/** One file of a conversation, by its name in the index, and how much of it the conversation uses when a later file continues it. */
type Part = { id: string; end?: number };

const INDEX = 'thread_history_1.sqlite';
/** The layouts compared with native's answers in `history-index.integration.test.ts`: Codex 0.177 and 0.180. */
const LAYOUTS = ['thread_id,next_rollout_byte_offset,next_rollout_ordinal', 'thread_id,next_rollout_byte_offset,next_rollout_ordinal,items_revision,items_revision_byte_offset'];
const MAX_PARTS = 64;
/** Native adds to the file first and to the index within 2 ms. */
const WRITE_MS = 25;
const DAY_MS = 86_400_000;
const loadNodeBuiltin = createRequire(import.meta.url);

/**
 * Whether native can show a conversation completely without loading it. It answers history requests from an index that
 * its writers keep. Of a conversation written without one the answer is empty or ends early, until native loads the
 * conversation, and then only its newest file is indexed. So every file has to be covered: the newest to its last byte,
 * and each earlier one (its own before a revert, or the one it was branched from) as far as the next file uses it.
 *
 * Only coverage is read here. What the conversation says always comes from native. `path` is the newest file, which
 * changes when the conversation is reverted: ask native for it just before.
 */
export async function indexedHistory(thread: Thread, env?: NodeJS.ProcessEnv): Promise<IndexedHistory> {
  try {
    const parts = await conversationParts(thread, env);
    if (!parts) return 'unknown';
    const first = await compare(thread, parts, env);
    if (first !== 'short') return first;
    await pause(WRITE_MS);
    return await compare(thread, parts, env);
  } catch { return 'unknown'; }
}

async function compare(thread: Thread, [newest, ...earlier]: Part[], env?: NodeJS.ProcessEnv): Promise<IndexedHistory> {
  const covered = await coverage([newest, ...earlier].map(part => part.id), env);
  // Measured last: whatever was written since the index was read makes the file longer than what the index covers.
  const size = await rolloutBytes(thread, env);
  if (!covered || size === undefined || covered.get(newest.id)! > size) return 'unknown';
  return covered.get(newest.id) === size && earlier.every(part => covered.get(part.id)! >= part.end!) ? 'complete' : 'short';
}

/** The files a conversation consists of, newest first. */
async function conversationParts(thread: Thread, env?: NodeJS.ProcessEnv): Promise<Part[] | undefined> {
  const parts: Part[] = [];
  let file = { path: thread.path, ...fileNames(thread.path) }, end: number | undefined;
  if (file.owner !== thread.id) return undefined;
  while (parts.length < MAX_PARTS) {
    const head = await rolloutHead({ id: file.owner!, path: file.path }, env);
    // Native reads older conversations, which have no such index, another way.
    if (head?.id !== file.owner || head.history_mode !== 'paginated') return undefined;
    parts.push({ id: file.id!, end });
    const base = head.history_base;
    if (base == null) return parts;
    if (typeof base.thread_id !== 'string' || !Number.isSafeInteger(base.end_byte_offset) || base.end_byte_offset < 0) return undefined;
    const path = await findFile(base.thread_id, dirname(file.path), env);
    if (!path) return undefined;
    file = { path, ...fileNames(path) }; end = base.end_byte_offset;
  }
  return undefined;
}

/** `rollout-<time>-<conversation>.jsonl` is the first file of a conversation; each later one adds an ID of its own. */
function fileNames(path: string): { owner?: string; id?: string } {
  const [, owner, part] = /-([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:_([\da-f-]{36}))?\.jsonl$/.exec(basename(path)) ?? [];
  return { owner, id: part ?? owner };
}

/** The file with this ID: beside the one that continues it, among the archived ones, or in the folder of the day its ID was made. */
async function findFile(id: string, beside: string, env?: NodeJS.ProcessEnv): Promise<string | undefined> {
  const home = await realpath(codexHome(env)), made = /^[\da-f]{8}-[\da-f]{4}-7/.test(id) ? parseInt(id.slice(0, 8) + id.slice(9, 13), 16) : undefined;
  // Days are local ones, and the computer may have moved to another time zone since.
  const days = made === undefined ? [] : [0, -DAY_MS, DAY_MS].map(shift => { const day = new Date(made + shift);
    return join(home, 'sessions', String(day.getFullYear()), ...[day.getMonth() + 1, day.getDate()].map(part => String(part).padStart(2, '0'))); });
  for (const folder of new Set([beside, ...days, join(home, 'archived_sessions')])) {
    for (const entry of await readdir(folder).catch(() => [])) {
      const path = join(folder, entry.replace(/\.zst$/, ''));
      if (fileNames(path).id === id) return path;
    }
  }
  return undefined;
}

/** How many bytes of each file the index covers, from one read-only look at it; -1 for one it does not know. */
async function coverage(ids: string[], env?: NodeJS.ProcessEnv): Promise<Map<string, number> | undefined> {
  const path = join(await realpath(codexHome(env)), INDEX);
  if (!existsSync(path)) return undefined;
  // A database nobody has open is read as it lies, because SQLite would otherwise add two files to Codex's folder.
  const [log, shared] = [`${path}-wal`, `${path}-shm`].map(file => existsSync(file));
  if (log !== shared) return undefined;
  const still = pathToFileURL(path); still.search = '?immutable=1';
  // Since Node 22.5; the CLI also runs on older ones. A bundler would drop the prefix of an import.
  const { DatabaseSync } = loadNodeBuiltin('node:sqlite') as typeof import('node:sqlite');
  const index: DatabaseSync = new DatabaseSync(log ? path : still, { readOnly: true });
  const covered = new Map<string, number>();
  try {
    index.exec('BEGIN');
    if (!LAYOUTS.includes(index.prepare("SELECT name FROM pragma_table_info('thread_history_projection_state')").all().map(row => row.name).join())) return undefined;
    const state = index.prepare('SELECT next_rollout_byte_offset AS covered FROM thread_history_projection_state WHERE thread_id = ?');
    for (const id of ids) {
      const bytes = state.get(id)?.covered ?? -1;
      if (!Number.isSafeInteger(bytes)) return undefined;
      covered.set(id, Number(bytes));
    }
  } finally { index.close(); }
  return !log && existsSync(`${path}-wal`) ? undefined : covered;
}
