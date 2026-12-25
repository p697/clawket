import { constants, statSync } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { pipeline, Readable, type Transform } from 'node:stream';
import zlib from 'node:zlib';
import { permissionPatch } from './settings.js';

// A supported 5 MiB image is ~6.7 MiB of base64 and native rollout formats
// may record it more than once. A small preview-size tail would reject a
// legitimate conversation just after it acquired image input.
const TAIL_BYTES = 32 * 1024 * 1024;
/** Content read to find a setting outside that tail or in a compressed file; the owner's largest is 0.3 GiB. */
const SCAN_BYTES = 1024 ** 3;
const HEAD_BYTES = 512, READ_BYTES = 1024 * 1024, MAX_BLOCKS = 65_536;
export interface ResumePermissions { resume: Record<string, unknown>; expected: Record<string, unknown>; anonymous?: true }
export type ResumeSpeed = { kind: 'native'; serviceTier: string | null; permissions?: ResumePermissions }
  | { kind: 'absent' } | { kind: 'unknown'; /** Stored compressed; this Node cannot read it. */ needsNewerNode?: true };
type Thread = { id: string; cwd: string; path?: string | null; modelProvider?: string };

/** Decode only audited native standard profiles; unknown anonymous policies must not become the global default. */
function resumePermissions(settings: any, cwd: string): ResumePermissions | undefined {
  const approvalPolicy = settings.approval_policy, approvalsReviewer = settings.approvals_reviewer;
  const granularKeys = ['sandbox_approval', 'rules', 'skill_approval', 'request_permissions', 'mcp_elicitations'];
  const granular = approvalPolicy && typeof approvalPolicy === 'object' && !Array.isArray(approvalPolicy)
    && Object.keys(approvalPolicy).length === 1 && approvalPolicy.granular
    && Object.keys(approvalPolicy.granular).length === granularKeys.length
    && granularKeys.every(key => typeof approvalPolicy.granular[key] === 'boolean');
  if ((!['never', 'on-request', 'untrusted', 'on-failure'].includes(approvalPolicy) && !granular)
    || !['user', 'auto_review', 'guardian_subagent'].includes(approvalsReviewer)) return;
  const common = { approvalPolicy, approvalsReviewer };
  const named = settings.active_permission_profile;
  if (named != null) {
    if (typeof named?.id !== 'string' || !/^[a-zA-Z0-9_.:-]{1,128}$/.test(named.id)) return;
    // Resolve the current native definition explicitly. Native must reject a
    // removed/restricted profile instead of falling back to another default.
    return { resume: { ...common, permissions: named.id }, expected: { ...common, permissions: named.id } };
  }
  const profile = settings.permission_profile;
  let mode: 'full-access' | 'read-only' | 'workspace' | undefined;
  if (profile?.type === 'disabled' && Object.keys(profile).length === 1) mode = 'full-access';
  else if (profile?.type === 'managed' && profile.network === 'restricted'
    && Object.keys(profile).every(k => ['type', 'network', 'file_system'].includes(k))
    && profile.file_system?.type === 'restricted' && Array.isArray(profile.file_system.entries)
    && Object.keys(profile.file_system).every(k => ['type', 'entries'].includes(k))) {
    const entries: string[] = [];
    for (const entry of profile.file_system.entries) {
      if (!entry || !['read', 'write'].includes(entry.access)
        || Object.keys(entry).some(k => !['path', 'access', 'missing_path_behavior'].includes(k))) return;
      let path: string;
      if (entry.path?.type === 'special' && Object.keys(entry.path).length === 2
        && entry.path.value && Object.keys(entry.path.value).length === 1
        && ['root', 'slash_tmp', 'tmpdir'].includes(entry.path.value.kind)) path = entry.path.value.kind;
      else if (entry.path?.type === 'path' && Object.keys(entry.path).length === 2 && typeof entry.path.path === 'string' && isAbsolute(entry.path.path)) path = resolve(entry.path.path);
      else return;
      entries.push(`${path}|${entry.access}|${entry.missing_path_behavior ?? ''}`);
    }
    const actual = [...new Set(entries)].sort();
    const root = ['root|read|'];
    const workspace = [...root, `${resolve(cwd)}|write|`, 'slash_tmp|write|', 'tmpdir|write|',
      ...['.git', '.agents', '.codex'].map(p => `${resolve(cwd, p)}|read|skip`)].sort();
    if (JSON.stringify(actual) === JSON.stringify(root)) mode = 'read-only';
    else if (JSON.stringify(actual) === JSON.stringify(workspace)) mode = 'workspace';
  }
  if (!mode) return;
  const sandbox = mode === 'full-access' ? 'danger-full-access' : mode === 'read-only' ? 'read-only' : 'workspace-write';
  return { resume: { ...common, sandbox }, expected: { ...permissionPatch(mode, cwd), ...common }, anonymous: true };
}

/** A long conversation continues in `rollout-…-<thread>_<segment>.jsonl`; native reports the latest file. */
function ownsRollout(path: string, threadId: string): boolean {
  const name = basename(path), at = name.lastIndexOf(`-${threadId}`);
  return at > 0 && /^(?:_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})?\.jsonl$/.test(name.slice(at + threadId.length + 1));
}

/** Changes whenever native writes the file, compresses it in place or continues in another one. Undefined when it cannot be found. */
export function rolloutStamp(thread: { id: string; path?: string | null; updatedAt?: number }): string | undefined {
  if (!thread.path || !isAbsolute(thread.path) || !ownsRollout(thread.path, thread.id)) return undefined;
  for (const path of [thread.path, `${thread.path}.zst`]) {
    const file = statSync(path, { throwIfNoEntry: false });
    if (file) return [basename(path), file.size, file.mtimeMs, thread.updatedAt].join(':');
  }
  return undefined;
}

/** What one parsed record proves: a setting, a file that starts this conversation, or one that continues earlier records. */
function evidence(row: any, thread: Thread): { settings: any } | 'started' | 'continued' | undefined {
  const event = row?.payload;
  if (row?.type === 'event_msg' && event?.type === 'thread_settings_applied' && event.thread_id === thread.id) return { settings: event.thread_settings };
  if (row?.type !== 'session_meta' || event?.id !== thread.id || typeof event.cwd !== 'string' || resolve(event.cwd) !== resolve(thread.cwd)) return;
  return event.history_base == null ? 'started' : 'continued';
}

function settingsSpeed(settings: any, thread: Thread): ResumeSpeed {
  if (!settings || typeof settings.cwd !== 'string' || resolve(settings.cwd) !== resolve(thread.cwd)
    || typeof settings.model_provider_id !== 'string' || settings.model_provider_id !== thread.modelProvider
    || !(settings.service_tier === null || (typeof settings.service_tier === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(settings.service_tier)))) return { kind: 'unknown' };
  const permissions = resumePermissions(settings, thread.cwd);
  return { kind: 'native', serviceTier: settings.service_tier, ...(permissions ? { permissions } : {}) };
}

/** Only a head that names another record type lets a line be dropped unread; anything unfamiliar is parsed. */
function irrelevant(head: string): boolean {
  const match = /^\{(?:"timestamp":"[^"\\]*",)?(?:"ordinal":\d+,)?"type":"(\w+)"(?:,"payload":\{"type":"(\w+)")?/.exec(head);
  if (!match || match[1] === 'session_meta') return false;
  return match[1] !== 'event_msg' || (match[2] !== undefined && match[2] !== 'thread_settings_applied');
}

/**
 * Declared content size of a file that is exactly one complete zstd frame, as
 * native writes it. Node's streaming decoder ends without an error on a
 * truncated frame and ignores whatever follows the first one, so an incomplete
 * file could otherwise pass off an older setting as the latest.
 */
async function packedContentSize(handle: FileHandle, size: number): Promise<number | undefined> {
  const head = Buffer.alloc(14); await handle.read(head, 0, head.length, 0);
  const flags = head[4], single = (flags >> 5) & 1, width = [single ? 1 : 0, 2, 4, 8][flags >> 6];
  // No dictionary, no reserved bit, and a declared size to compare the output with.
  if (head.readUInt32LE(0) !== 0xfd2fb528 || flags & 0b1011 || !width) return;
  const field = single ? 5 : 6, content = width === 8 ? Number(head.readBigUInt64LE(field)) : head.readUIntLE(field, width) + (width === 2 ? 256 : 0);
  const block = Buffer.alloc(3);
  let at = field + width;
  for (let count = 0; count < MAX_BLOCKS; count++) {
    if ((await handle.read(block, 0, 3, at)).bytesRead !== 3) return;
    const header = block.readUIntLE(0, 3), type = (header >> 1) & 3;
    if (type === 3) return;
    at += 3 + (type === 1 ? 1 : header >>> 3);
    if (header & 1) return at + (flags & 4 ? 4 : 0) === size ? content : undefined;
  }
}

/** What a file holds, unpacked when `unpack` is given. The handle stays open; whoever reads destroys both streams. */
function contents(handle: FileHandle, size: number, unpack?: () => Transform): { raw: Readable; source: Readable } {
  // A stream made from the handle would close it; the caller still compares the file afterwards.
  const raw = Readable.from((async function* () {
    for (let at = 0; at < size;) {
      const part = await handle.read(Buffer.allocUnsafe(READ_BYTES), 0, Math.min(READ_BYTES, size - at), at);
      if (!part.bytesRead) return;
      at += part.bytesRead; yield part.buffer.subarray(0, part.bytesRead);
    }
  })(), { objectMode: false });
  return { raw, source: unpack ? pipeline(raw, unpack(), () => {}) : raw };
}
/** Since Node 22.15. */
const unpacker = (): (() => Transform) | undefined => (zlib as unknown as { createZstdDecompress?: () => Transform }).createZstdDecompress;

/** Reads a whole rollout front to back in bounded memory; the last setting wins. */
async function scanRollout(handle: FileHandle, size: number, thread: Thread, unpack?: () => Transform): Promise<ResumeSpeed> {
  const content = unpack ? await packedContentSize(handle, size) : size;
  if (!content || content > SCAN_BYTES) return { kind: 'unknown' };
  const { raw, source } = contents(handle, size, unpack);
  let latest: { settings: any } | undefined, started = false, continued = false;
  let parts: Buffer[] = [], length = 0, total = 0, dropped = false;
  const take = (piece: Buffer) => {
    if (dropped || !piece.length) return;
    const checked = length >= HEAD_BYTES; parts.push(piece); length += piece.length;
    // Messages and images can be megabytes long, so most lines are decided by their start.
    if (!checked && length >= HEAD_BYTES && irrelevant(Buffer.concat(parts).toString('utf8', 0, HEAD_BYTES))) { parts = []; dropped = true; }
    else if (length > TAIL_BYTES) throw new Error('Unrecognized oversized record');
  };
  const finish = () => {
    const line = dropped ? '' : Buffer.concat(parts).toString('utf8');
    parts = []; length = 0; dropped = false;
    if (!line.trim()) return;
    const found = evidence(JSON.parse(line), thread);
    if (found === 'started') started = true; else if (found === 'continued') continued = true; else if (found) latest = found;
  };
  try {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      total += chunk.length; if (total > content) return { kind: 'unknown' };
      let from = 0;
      for (let at = chunk.indexOf(10); at >= 0; at = chunk.indexOf(10, from)) { take(chunk.subarray(from, at)); finish(); from = at + 1; }
      take(chunk.subarray(from));
    }
  } finally { source.destroy(); raw.destroy(); }
  // Native ends every record with a newline; a partial last one may be a newer setting.
  if (total !== content || length || dropped) return { kind: 'unknown' };
  if (latest) return settingsSpeed(latest.settings, thread);
  return { kind: started && !continued ? 'absent' : 'unknown' };
}

export function codexHome(env?: NodeJS.ProcessEnv): string { return env?.CODEX_HOME || process.env.CODEX_HOME || join(homedir(), '.codex'); }

/** Opens a file and never what a link leads to. Windows has no flag for that, so there the link itself is looked at. */
async function openUnlinked(path: string): Promise<FileHandle> {
  if (constants.O_NOFOLLOW === undefined && (await lstat(path)).isSymbolicLink()) throw new Error('A link, not a file');
  return await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
}

/** Opens the file native reports for a conversation, only inside its own folders. Throws when it cannot or may not be read. */
async function openRollout(thread: Pick<Thread, 'id' | 'path'>, env?: NodeJS.ProcessEnv): Promise<{ handle: FileHandle; packed: boolean }> {
  const path = thread.path;
  if (!path || !isAbsolute(path) || !ownsRollout(path, thread.id)) throw new Error('Not a file of this conversation');
  const local = relative(await realpath(codexHome(env)), await realpath(dirname(path)));
  if (isAbsolute(local) || local === '..' || local.startsWith(`..${process.platform === 'win32' ? '\\' : '/'}`)
    || !['sessions', 'archived_sessions'].includes(local.split(/[/\\]/)[0])) throw new Error('Outside the conversation folders');
  // Native compresses a conversation in place after about an idle week and still reports the plain name.
  try { return { handle: await openUnlinked(path), packed: false }; } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { handle: await openUnlinked(`${path}.zst`), packed: true };
  }
}

/** How many bytes native has written to one file of a conversation, unpacked. Undefined when unsure. */
export async function rolloutBytes(thread: Pick<Thread, 'id' | 'path'>, env?: NodeJS.ProcessEnv): Promise<number | undefined> {
  const { handle, packed } = await openRollout(thread, env);
  try {
    const file = await handle.stat();
    if (!file.isFile() || file.nlink !== 1) return undefined;
    return packed ? await packedContentSize(handle, file.size) : file.size;
  } finally { await handle.close(); }
}

/** What a conversation file says about itself in its first record, such as the file it continues. Undefined when unsure. */
export async function rolloutHead(thread: Pick<Thread, 'id' | 'path'>, env?: NodeJS.ProcessEnv): Promise<any> {
  const { handle, packed } = await openRollout(thread, env), unpack = packed ? unpacker() : undefined;
  let streams: ReturnType<typeof contents> | undefined;
  try {
    if (packed && !unpack) return undefined;
    streams = contents(handle, (await handle.stat()).size, unpack);
    const parts: Buffer[] = []; let length = 0;
    for await (const chunk of streams.source as AsyncIterable<Buffer>) {
      const end = chunk.indexOf(10);
      parts.push(end < 0 ? chunk : chunk.subarray(0, end)); length += chunk.length;
      if (end >= 0) { const row = JSON.parse(Buffer.concat(parts).toString('utf8')); return row?.type === 'session_meta' ? row.payload : undefined; }
      if (length > TAIL_BYTES) return undefined;
    }
    return undefined;
  } finally { streams?.source.destroy(); streams?.raw.destroy(); await handle.close(); }
}

/** Native resume omits persisted speed and anonymous permissions; never use an old Bridge cache. */
export async function nativeResumeSpeed(thread: Thread, env?: NodeJS.ProcessEnv): Promise<ResumeSpeed> {
  let handle: FileHandle | undefined;
  try {
    const rollout = await openRollout(thread, env), { packed } = rollout;
    handle = rollout.handle;
    const before = await handle.stat();
    if (!before.isFile() || before.nlink !== 1 || before.size === 0) return { kind: 'unknown' };
    const unchanged = async () => {
      const after = await handle!.stat();
      return after.size === before.size && after.mtimeMs === before.mtimeMs && after.nlink === 1;
    };
    // Node 22.15+/23.8+ only.
    const unpack = unpacker();
    if (packed && !unpack) return { kind: 'unknown', needsNewerNode: true };
    const length = Math.min(before.size, TAIL_BYTES), offset = before.size - length;
    if (!packed) {
      const bytes = Buffer.alloc(length); let read = 0;
      while (read < length) {
        const part = await handle.read(bytes, read, length - read, offset + read);
        if (!part.bytesRead) return { kind: 'unknown' };
        read += part.bytesRead;
      }
      if (!await unchanged()) return { kind: 'unknown' };
      const lines = bytes.toString('utf8').split('\n');
      if (offset) lines.shift();
      let started = false, continued = false;
      for (let index = lines.length - 1; index >= 0; index--) {
        if (!lines[index].trim()) continue;
        const found = evidence(JSON.parse(lines[index]), thread);
        if (found === 'started') started = true; else if (found === 'continued') continued = true;
        else if (found) return settingsSpeed(found.settings, thread);
      }
      if (!offset) return { kind: started && !continued ? 'absent' : 'unknown' };
    }
    // A tail without a matching event does not prove none exists.
    const found = await scanRollout(handle, before.size, thread, packed ? unpack : undefined);
    return await unchanged() ? found : { kind: 'unknown' };
  } catch { return { kind: 'unknown' }; }
  finally { await handle?.close(); }
}
