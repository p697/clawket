import { constants } from 'node:fs';
import { open, realpath, type FileHandle } from 'node:fs/promises';
import { getSessionMessages, type SessionMessage, type SessionStore } from '@anthropic-ai/claude-agent-sdk';
import { transcriptPath } from './preview-tail.js';

const MiB = 1024 * 1024;
/** The SDK reads a transcript up to this size whole; that takes a few dozen milliseconds. */
const SMALL_BYTES = 5 * MiB;
/** How far back from the end to look, in turn. Beyond the last step the SDK reads the file. */
const REACH_BYTES = [4, 8, 16, 32, 64].map(size => size * MiB);
/** The SDK looks for a compaction only at the start of a line. */
const BOUNDARY = Buffer.from('"compact_boundary"'), BOUNDARY_HEAD_BYTES = 256;
/** Parsing lets other requests of this process in between, as the SDK does. */
const PARSE_BYTES = 512 * 1024;
const LINE_END = 10;
const ROW_TYPES = new Set(['user', 'assistant', 'progress', 'system', 'attachment']);

type Row = { type: string; uuid: string; message?: unknown; [key: string]: any };
type Kept = { preservedMessages?: { anchorUuid?: string; uuids?: string[] }; preservedSegment?: { headUuid?: string; anchorUuid?: string; tailUuid?: string } };

/**
 * The SDK's `getSessionMessages`, from the end of a long transcript instead of all of it. A conversation shows
 * only what follows its last compaction, so the rows from there on hold everything the SDK would return: the
 * same messages, the same count and therefore the same cursors. The SDK still decides their order and branch;
 * this only decides which rows it gets. Whenever these do not provably suffice, the SDK reads the file itself.
 */
export async function claudeSessionMessages(sessionId: string, options: { dir: string; limit?: number }): Promise<SessionMessage[]> {
  return await readTail(sessionId, options).catch(() => undefined) ?? getSessionMessages(sessionId, options);
}

async function readTail(sessionId: string, options: { dir: string; limit?: number }): Promise<SessionMessage[] | undefined> {
  // With this variable the SDK looks in another folder first.
  if (process.env.CLAUDE_CODE_PROJECT_DIR_NAME) return undefined;
  const path = transcriptPath(sessionId, (await realpath(options.dir)).normalize('NFC'));
  if (!path) return undefined;
  const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.size <= SMALL_BYTES) return undefined;
    let tail = Buffer.alloc(0), start = info.size;
    for (const reach of REACH_BYTES) {
      const from = Math.max(0, info.size - reach), more = await readRange(handle, from, start);
      // Shortened while it was read.
      if (!more) return undefined;
      tail = Buffer.concat([more, tail]); start = from;
      const part = neededPart(tail, start === 0);
      if (!part) continue;
      const messages = await arrange(sessionId, options, await parseRows(tail, part.from), part.whole);
      // Claude Code removes a withdrawn message by shortening the file; parts read before and after do not fit together.
      if ((await handle.stat()).size < info.size) return undefined;
      if (messages) return messages;
      if (part.whole) return undefined;
    }
    return undefined;
  } finally { await handle.close(); }
}

async function readRange(handle: FileHandle, from: number, to: number): Promise<Buffer | undefined> {
  const bytes = Buffer.allocUnsafe(to - from);
  for (let read = 0; read < bytes.length;) {
    const { bytesRead } = await handle.read(bytes, read, bytes.length - read, from + read);
    if (!bytesRead) return undefined;
    read += bytesRead;
  }
  return bytes;
}

/**
 * Where the rows to use begin, once the tail holds a compaction. `whole`: the SDK would use the same rows, because
 * it drops everything before a compaction that carried no messages over. One that did refers to rows before it.
 */
function neededPart(tail: Buffer, complete: boolean): { from: number; whole: boolean } | undefined {
  let compacted = false;
  for (let hit = tail.lastIndexOf(BOUNDARY); hit >= 0;) {
    const line = tail.lastIndexOf(LINE_END, hit) + 1, end = tail.indexOf(LINE_END, hit);
    // The start of this line is still missing.
    if (!line && !complete) break;
    // Without its line end the row may still be being written; the SDK drops nothing for it either.
    const kept = hit - line < BOUNDARY_HEAD_BYTES && end >= 0 ? boundaryKept(tail.toString('utf8', line, end)) : undefined;
    if (kept === false) return { from: line, whole: true };
    compacted ||= kept === true;
    hit = line ? tail.lastIndexOf(BOUNDARY, line - 1) : -1;
  }
  if (complete) return { from: 0, whole: true };
  return compacted ? { from: tail.indexOf(LINE_END) + 1, whole: false } : undefined;
}

/** Whether a compaction carried messages over; undefined when the line is none. */
function boundaryKept(line: string): boolean | undefined {
  try {
    const row = JSON.parse(line);
    if (row?.type !== 'system' || row.subtype !== 'compact_boundary') return undefined;
    return !!(row.compactMetadata?.preservedSegment || row.compactMetadata?.preservedMessages);
  } catch { return undefined; }
}

async function parseRows(tail: Buffer, from: number): Promise<Row[]> {
  const rows: Row[] = [];
  let pause = from + PARSE_BYTES;
  for (let at = from; at < tail.length;) {
    if (at >= pause) { await new Promise(resolve => setImmediate(resolve)); pause = at + PARSE_BYTES; }
    const next = tail.indexOf(LINE_END, at), end = next < 0 ? tail.length : next;
    // A crash can leave zero bytes before a row; the SDK skips them.
    while (at < end && tail[at]! <= 32) at++;
    try {
      const row = JSON.parse(tail.toString('utf8', at, end));
      if (ROW_TYPES.has(row?.type) && typeof row.uuid === 'string') rows.push(row);
    } catch { /* The SDK skips an unreadable line too, such as the one being written. */ }
    at = end + 1;
  }
  return rows;
}

/**
 * The SDK's messages for these rows; undefined when a row outside them could change the answer. Every absent parent
 * is stood in for: a stand-in among the messages means the conversation reaches further back.
 */
async function arrange(sessionId: string, options: { dir: string; limit?: number }, rows: Row[], whole: boolean): Promise<SessionMessage[] | undefined> {
  const present = new Set(rows.map(row => row.uuid)), absent = new Set<string>();
  for (const row of rows) {
    if (typeof row.parentUuid === 'string' && row.parentUuid && !present.has(row.parentUuid)) absent.add(row.parentUuid);
    // The SDK ignores a compaction whose carried-over messages are gone. Whether they are, only the rows before these can tell.
    const { preservedMessages: kept, preservedSegment: segment } = (row.compactMetadata ?? {}) as Kept;
    if (kept && ![kept.anchorUuid, ...(kept.uuids ?? [])].every(uuid => present.has(uuid!))) return undefined;
    if (segment && ![segment.headUuid, segment.anchorUuid, segment.tailUuid].every(uuid => present.has(uuid!))) return undefined;
  }
  const standIns = [...absent].map(uuid => ({ type: 'user', uuid, parentUuid: null, sessionId, message: { role: 'user', content: '' } }));
  const sessionStore: SessionStore = { load: async () => [...standIns, ...rows], append: async () => { throw new Error('Read-only'); } };
  // Without the limit, which could cut off a stand-in.
  const messages = await getSessionMessages(sessionId, { dir: options.dir, sessionStore });
  // Without a message the conversation may be one from before these rows.
  if (!messages.length || messages.some(message => absent.has(message.uuid))) return undefined;
  const limited = options.limit ? messages.slice(0, options.limit) : messages;
  if (whole) return limited;
  // The SDK adds every row of a shown reply, also from before the messages a compaction carried over. Claude Code writes
  // one reply after another, so an earlier reply that is not shown proves that the shown ones begin after it.
  const shown = new Set(messages.map(replyId)), first = rows.find(row => row.type === 'assistant' && !row.isSidechain);
  return first && !shown.has(replyId(first)) ? limited : undefined;
}

function replyId(row: { message?: unknown }): unknown {
  return (row.message as { id?: unknown } | undefined)?.id;
}
