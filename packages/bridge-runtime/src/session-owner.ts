import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, type BigIntStats } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { processStartedAt } from './process-start.js';
import { isSameFile } from './same-file.js';

/**
 * Which process of this user has something exclusive, in files every Clawket
 * version understands. A directory holds:
 *
 * - `owner.lock`: the owner. Bridges up to 3.1.24 write and read `{pid, nonce}`;
 *   every later field is optional, and they ignore it.
 * - `owner-recovery.lock`: somebody is replacing the lock of an owner that is gone.
 * - `want`: another Clawket process is waiting for this conversation.
 */
type Owner = { pid: number; nonce: string; startedAt?: string; native?: true };
const LOCK = 'owner.lock', RECOVERY = 'owner-recovery.lock', WANT = 'want';
const MAX_BYTES = 1024;
/** Creating a file and writing it are two steps; an unreadable file this young may be between them. */
const WRITING_MS = 10_000;

export type OwnerLockProblem = 'directory' | 'create' | 'recovering' | 'malformed' | 'process' | 'held' | 'changed' | 'unverified';
export class OwnerLockError extends Error {
  /** `contended`: another process has the lock or is just taking it. Otherwise the files are unusable, which proves no owner. */
  constructor(readonly problem: OwnerLockProblem, readonly contended: boolean, cause?: unknown) {
    super(`Owner lock: ${problem}`, { cause });
    this.name = 'OwnerLockError';
  }
}

let ownStart: { value: string | undefined } | undefined;
function describeSelf(native: boolean): string {
  ownStart ??= { value: processStartedAt(process.pid) };
  const owner: Owner = { pid: process.pid, nonce: randomUUID(),
    ...(ownStart.value ? { startedAt: ownStart.value } : {}), ...(native ? { native: true } : {}) };
  return JSON.stringify(owner);
}

const isMissing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

function read(path: string): { owner: Owner; stat: BigIntStats } {
  const stat = lstatSync(path, { bigint: true }), writing = Math.abs(Date.now() - Number(stat.mtimeMs)) < WRITING_MS;
  if (!stat.isFile() || stat.size > MAX_BYTES || stat.nlink !== 1n) throw new OwnerLockError('malformed', writing);
  let owner: Owner;
  try { owner = JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) { throw isMissing(error) ? error : new OwnerLockError('malformed', writing); }
  if (!Number.isSafeInteger(owner?.pid) || owner.pid <= 0) throw new OwnerLockError('process', writing);
  return { owner, stat };
}

/** A process that cannot be checked is not gone; `unverified` then says why. */
function liveness(owner: Owner): { gone: boolean; unverified?: unknown } {
  let unverified: unknown;
  try { process.kill(owner.pid, 0); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ESRCH') return { gone: true };
    unverified = error;
  }
  // The number may belong to another program by now.
  const startedAt = typeof owner.startedAt === 'string' ? processStartedAt(owner.pid) : undefined;
  if (startedAt && startedAt !== owner.startedAt) return { gone: true };
  return { gone: false, ...(unverified ? { unverified } : {}) };
}

/** Whether somebody is at work behind this file. */
function occupied(path: string): boolean {
  try { return !liveness(read(path).owner).gone; }
  catch (error) { return !(error instanceof OwnerLockError) || error.contended; }
}

function removeOwn(path: string, content: string): void {
  try { if (readFileSync(path, 'utf8') === content) unlinkSync(path); } catch { /* Never remove another owner's file. */ }
}

/** Held until `close`, or until this process is gone. A live owner never expires. */
export class OwnerLock {
  private readonly path: string;
  private readonly content: string;

  constructor(directory: string, private readonly native = false) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    if (!lstatSync(directory).isDirectory() || lstatSync(directory).isSymbolicLink()) throw new OwnerLockError('directory', false);
    this.path = join(directory, LOCK);
    this.content = describeSelf(native);
    if (this.create()) return;
    // Two contenders must not both decide the same old lock is stale and unlink a replacement.
    const recovery = join(directory, RECOVERY);
    try { writeFileSync(recovery, this.content, { flag: 'wx', mode: 0o600 }); }
    catch (error) { throw new OwnerLockError('recovering', (error as NodeJS.ErrnoException).code === 'EEXIST' && occupied(recovery), error); }
    try { this.replace(); }
    finally { removeOwn(recovery, this.content); }
  }

  private create(): boolean {
    try { writeFileSync(this.path, this.content, { flag: 'wx', mode: 0o600 }); return true; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw new OwnerLockError('create', false, error);
    }
  }

  private replace(): void {
    const old = this.current();
    if (old) {
      const state = liveness(old.owner);
      // Between two owners named only for information, native has already decided for the later one.
      if (!state.gone && !(this.native && old.owner.native)) {
        throw new OwnerLockError(state.unverified ? 'unverified' : 'held', true, state.unverified);
      }
      // Look at the file again before removing the old lock.
      const stat = lstatSync(this.path, { bigint: true, throwIfNoEntry: false });
      if (stat && !isSameFile(stat, old.stat)) throw new OwnerLockError('changed', true);
      rmSync(this.path, { force: true });
    }
    if (!this.create()) throw new OwnerLockError('held', true);
  }

  /** Undefined when the owner let go in the meantime; whether somebody else was faster is for `create` to find out. */
  private current(): ReturnType<typeof read> | undefined {
    try { return read(this.path); }
    catch (error) { if (isMissing(error)) return undefined; throw error; }
  }

  close(): void { removeOwn(this.path, this.content); }
}

/** Backends whose native conversations need Clawket's own lock across processes; the others serialise writers themselves. */
export type SessionBackend = 'claude-code' | 'codex' | 'pi';

/** `root` replaces the shared directory in tests only: every Clawket process must use the same one. */
function sessionDirectory(backend: SessionBackend, nativeId: string, root?: string): string {
  return join(root ?? join(homedir(), '.clawket', backend, 'session-owners'), createHash('sha256').update(nativeId).digest('hex'));
}

/**
 * One owner per native conversation among all Clawket processes of this user:
 * every Bridge, whatever its pairing or environment, and the engine. Take it
 * before a native process loads the conversation for writing, never for reading
 * and never for Clawket's private copies (Pi).
 *
 * `native` marks a record that only names the owner, because the backend itself
 * keeps a second writer out. It never replaces a live lock without that mark.
 */
export class SessionOwnerLock extends OwnerLock {
  constructor(backend: SessionBackend, nativeId: string, options: { root?: string; native?: boolean } = {}) {
    super(sessionDirectory(backend, nativeId, options.root), options.native);
  }
}

/** The live Clawket process that has a conversation loaded, so a refusal can name Clawket instead of a terminal or another app. */
export function sessionOwner(backend: SessionBackend, nativeId: string, root?: string): { pid: number; native: boolean } | undefined {
  try {
    const { owner } = read(join(sessionDirectory(backend, nativeId, root), LOCK));
    return liveness(owner).gone ? undefined : { pid: owner.pid, native: owner.native === true };
  } catch { return undefined; }
}

/**
 * Ask the Clawket process that has a conversation loaded to leave it as soon as
 * it is idle. The request stands until the returned function withdraws it or
 * this process is gone. It is a wish, not a claim: the conversation still has to
 * be acquired. Codex conversations honour it where native keeps a second writer
 * out, unless a Desktop broker is connected. Claude Code ones do not: their
 * Bridge cannot see background work that outlives a reply, and closing the
 * process would end it.
 */
export function requestSession(backend: SessionBackend, nativeId: string, root?: string): () => void {
  const directory = sessionDirectory(backend, nativeId, root);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const content = describeSelf(false), path = join(directory, WANT), pending = `${path}.${randomUUID()}`;
  writeFileSync(pending, content, { flag: 'wx', mode: 0o600 });
  try { renameSync(pending, path); }
  catch (error) { removeOwn(pending, content); throw error; }
  return () => removeOwn(path, content);
}

/** Whether a live Clawket process is waiting for a conversation. */
export function sessionWanted(backend: SessionBackend, nativeId: string, root?: string): boolean {
  try { return !liveness(read(join(sessionDirectory(backend, nativeId, root), WANT)).owner).gone; }
  catch { return false; }
}
