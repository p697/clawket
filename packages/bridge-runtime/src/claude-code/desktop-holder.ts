import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { processStartTimes, startTime } from '../process-start.js';
import { isFresh } from './freshness.js';
import { gone, ownerStatus, type ClaudeOwner } from './owners.js';

/**
 * What Claude Code and the Claude desktop app write on this computer about their own conversations. Reading it starts
 * nothing. Only the named fields leave this module: both kinds of file also hold access keys and connector settings.
 */

/** A running Claude Code process with a conversation open, whichever program started it. */
export interface ClaudeHolder extends ClaudeOwner {
  pid: number;
  /** The program behind it, in Claude Code's words: `claude-desktop`, `cli`, `claude-vscode`, `sdk-cli`. */
  from?: string;
  /** Unix milliseconds since when it has `status`. */
  since?: number;
}
export type ClaudeHolders = { known: true; owners: ClaudeHolder[] } | { known: false; owners: [] };

const MAX_HOLDER_BYTES = 256 * 1024;
/** `ps` tells start times to the second. */
const SAME_START_MS = 2_000;
const ZONE_STEP_MS = 15 * 60_000;
/** Whether two start times are one, whichever time zone each was written in. */
const sameStart = (one: number, other: number) => { const apart = Math.abs(one - other) % ZONE_STEP_MS; return Math.min(apart, ZONE_STEP_MS - apart) <= SAME_START_MS; };
/** A number belongs to one process while that runs, so the comparison below is repeated only now and then. */
const COMPARED_MS = 60_000;
/** `<pid> <recorded start>` of the files whose process was the one that wrote them, with the time of the comparison. */
let compared = new Map<string, number>();

type Row = Record<string, unknown>;
type HolderFile = { pid: number; writtenAt: number; /** Absent when it cannot be read as one. */ row?: Row };
const text = (value: unknown) => typeof value === 'string' && value ? value : undefined;
const time = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;

async function holderFile(directory: string, name: string, retry = true): Promise<HolderFile | undefined> {
  const path = join(directory, name), pid = Number(name.slice(0, -'.json'.length));
  if (gone(pid)) return undefined;
  let writtenAt = 0;
  try {
    const file = await stat(path);
    writtenAt = file.mtimeMs;
    const row: unknown = file.size <= MAX_HOLDER_BYTES ? JSON.parse(await readFile(path, 'utf8')) : undefined;
    if (row && typeof row === 'object' && !Array.isArray(row)) return { pid, writtenAt, row: row as Row };
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; }
  if (!retry) return { pid, writtenAt };
  // Read in the middle of being written.
  await new Promise(resolve => setTimeout(resolve, 50));
  return holderFile(directory, name, false);
}

/** The files a process left behind when it ended without cleaning up, and whose number another program has now. */
async function leftBehind(files: HolderFile[]): Promise<Set<HolderFile>> {
  const recorded = (file: HolderFile) => `${file.pid} ${text(file.row?.procStart) ?? ''}`;
  const still = new Map([...compared].filter(([key, at]) => isFresh(at, COMPARED_MS) && files.some(file => recorded(file) === key)));
  const open = files.filter(file => !still.has(recorded(file)));
  const started = await processStartTimes(open.map(file => file.pid)), left = new Set<HolderFile>();
  for (const file of open) {
    const now = started.get(file.pid), then = startTime(file.row?.procStart);
    if (now === undefined) continue;
    if (then !== undefined ? !sameStart(now, then) : now > file.writtenAt + SAME_START_MS) left.add(file);
    else if (file.row) still.set(recorded(file), Date.now());
  }
  compared = still;
  return left;
}

/**
 * Who has which conversation open, from the file every Claude Code process keeps about itself. Fits
 * `ClaudeOptions.listOwners`. Evidence for showing and for refusing, never for starting: a file that is missing or late
 * proves nothing. Anything unreadable about a live process makes the whole answer unknown.
 */
export async function claudeHolders(): Promise<ClaudeHolders> {
  const directory = join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'sessions');
  let names: string[];
  try { names = await readdir(directory); }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'ENOENT' ? { known: true, owners: [] } : { known: false, owners: [] }; }
  // Beside each file lies a `.key`, which is never opened.
  const files = (await Promise.all(names.filter(name => /^[1-9]\d*\.json$/.test(name)).map(name => holderFile(directory, name)))).filter(file => !!file);
  const left = await leftBehind(files), owners: ClaudeHolder[] = [];
  for (const file of files) {
    if (left.has(file)) continue;
    const row = file.row, sessionId = text(row?.sessionId);
    // The background service itself has no conversation.
    if (row && !sessionId && (row.kind === 'daemon' || row.kind === 'daemon-worker')) continue;
    if (!row || !sessionId) return { known: false, owners: [] };
    const from = text(row.entrypoint), since = time(row.statusUpdatedAt) ?? time(row.startedAt);
    owners.push({ sessionId, cwd: text(row.cwd) ?? '', pid: file.pid, status: ownerStatus(row.status),
      ...(from ? { from } : {}), ...(since !== undefined ? { since } : {}) });
  }
  return { known: true, owners };
}

/** What the Claude desktop app recorded about one of its conversations. */
export interface ClaudeDeskEntry {
  /** The app's own identity of the conversation, for a link that opens it there. */
  id: string;
  title: string;
  archived: boolean;
  lastActivityAt: number;
  /** A turn has begun and not ended there. */
  turnOpen: boolean;
  /** Native identities the conversation had before, such as before it was rewound. */
  priorNativeIds: string[];
  lastReplyId?: string;
  /** The app's own summary of its last turn. */
  summary?: { state: string; detail: string; needs: string; asksUser: boolean; /** The reply it is about. */ replyId?: string };
}

const MAX_DESK_BYTES = 8 * 1024 * 1024;
/** The index holds a folder per account, that one per organization, and that the conversations. */
const DESK_DEPTH = 3;
let desk = new Map<string, { stamp: string; nativeId?: string; entry?: ClaudeDeskEntry }>();

function deskEntry(row: Row): { nativeId?: string; entry?: ClaudeDeskEntry } {
  const id = text(row.sessionId), nativeId = text(row.cliSessionId);
  if (!id || !nativeId) return {};
  const lastReplyId = text(row.lastAssistantUuid), prior = Array.isArray(row.priorCliSessionIds) ? row.priorCliSessionIds : [];
  const summary = row.postTurnSummary && typeof row.postTurnSummary === 'object' ? row.postTurnSummary as Row : {};
  const state = text(summary.status_category), replyId = text(summary.summarizes_uuid) ?? text(row.postTurnSummaryFor);
  return { nativeId, entry: { id, title: text(row.title) ?? '', archived: row.isArchived === true, lastActivityAt: time(row.lastActivityAt) ?? 0,
    turnOpen: !!row.turnOpenAt, priorNativeIds: prior.filter(item => typeof item === 'string'), ...(lastReplyId ? { lastReplyId } : {}),
    ...(state ? { summary: { state, detail: text(summary.status_detail) ?? '', needs: text(summary.needs_action) ?? '',
      asksUser: summary.asks_user === true, ...(replyId ? { replyId } : {}) } } : {}) } };
}

/**
 * The Claude desktop app's session index by native conversation identity, on macOS; empty elsewhere. A file that
 * changed is read again; one that is being written keeps what it said before.
 */
export async function claudeDesk(): Promise<Map<string, ClaudeDeskEntry>> {
  if (process.platform !== 'darwin') return new Map();
  const seen: typeof desk = new Map();
  const visit = async (directory: string, depth: number): Promise<void> => {
    let rows;
    try { rows = await readdir(directory, { withFileTypes: true }); } catch { return; }
    for (const row of rows) {
      const path = join(directory, row.name);
      if (row.isDirectory()) { if (depth < DESK_DEPTH) await visit(path, depth + 1); continue; }
      if (!row.isFile() || !/^local_.*\.json$/.test(row.name)) continue;
      const known = desk.get(path);
      try {
        const file = await stat(path), stamp = `${file.size}:${file.mtimeMs}`;
        if (known?.stamp === stamp) { seen.set(path, known); continue; }
        if (file.size > MAX_DESK_BYTES) continue;
        seen.set(path, { stamp, ...deskEntry(JSON.parse(await readFile(path, 'utf8')) as Row) });
      } catch { if (known) seen.set(path, known); }
    }
  };
  await visit(join(homedir(), 'Library', 'Application Support', 'Claude', 'claude-code-sessions'), 1);
  desk = seen;
  const newest = new Map<string, ClaudeDeskEntry>();
  for (const { nativeId, entry } of seen.values()) {
    if (nativeId && entry && !(newest.get(nativeId)?.lastActivityAt! >= entry.lastActivityAt)) newest.set(nativeId, entry);
  }
  return newest;
}
