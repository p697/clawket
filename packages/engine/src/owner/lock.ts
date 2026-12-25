import { createHash, randomBytes } from 'node:crypto';
import { linkSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { delay, isNonce } from '../home';
import { isAlive, startedAt } from '../platform';
import { codeOf, isJson, replaceFile } from '../store/files';

/** Who started the engine. */
export type Starter = 'service' | 'desktop' | 'terminal';

/** The one engine of a folder. */
export interface Owner {
  pid: number;
  /** As the system says it. Absent when it did not tell. */
  startedAt?: string;
  /** 32 hex digits, new for every run. */
  nonce: string;
  by: Starter;
  version: string;
}

const LOCK = 'owner.lock';
/** Where there are no hard links, a file can be seen before it is filled. */
const BEING_WRITTEN = 5000;

export const readStarter = (value: unknown): Starter => (value === 'service' || value === 'desktop' ? value : 'terminal');

export async function newOwner(by: Starter, version: string): Promise<Owner> {
  return { pid: process.pid, startedAt: await startedAt(process.pid), nonce: randomBytes(16).toString('hex'), by, version };
}

/** The owner of a folder, whether or not its process still runs. */
export const readOwner = (home: string): Promise<Owner | undefined> => read(join(home, LOCK));

async function read(path: string): Promise<Owner | undefined> {
  for (let left = 40; ; left -= 1) {
    let text: string;
    let age: number;
    try {
      text = readFileSync(path, 'utf8');
      age = Math.abs(Date.now() - statSync(path).mtimeMs);
    } catch (error) {
      if (codeOf(error) === 'ENOENT') return undefined;
      // Windows refuses for a moment while the file is removed.
      if (left <= 0) throw error;
      await delay(50);
      continue;
    }
    const owner = parse(text);
    if (owner) return owner;
    // Damaged for good, as after a power failure. It has no process, and a name of its own to be replaced by.
    if (age > BEING_WRITTEN) return { pid: 0, nonce: createHash('sha256').update(`${path}\n${text}`).digest('hex').slice(0, 32), by: 'terminal', version: '' };
    await delay(50);
  }
}

function parse(text: string): Owner | undefined {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isJson(data) || !isNonce(data.nonce) || !Number.isSafeInteger(data.pid) || (data.pid as number) <= 0) return undefined;
  return {
    pid: data.pid as number,
    ...(typeof data.startedAt === 'string' && { startedAt: data.startedAt }),
    nonce: data.nonce,
    by: readStarter(data.by),
    version: typeof data.version === 'string' ? data.version : '',
  };
}

/** Its process exists. Another program may have got the number since: `isReplaced` tells. */
export const seemsAlive = ({ pid }: Owner): boolean => pid > 0 && isAlive(pid);

/**
 * Whether another process has the owner's number by now. Only asked about an owner that does not answer. Where
 * the system does not tell the start, the owner counts as running: two engines are worse than none.
 */
export async function isReplaced(owner: Owner): Promise<boolean> {
  if (owner.startedAt === undefined) return false;
  const now = await startedAt(owner.pid);
  return now !== undefined && now !== owner.startedAt;
}

/** Creates a file together with its content, or gives false when there is one. */
function createWhole(path: string, text: string): boolean {
  const temporary = join(path, '..', `${LOCK}.tmp-${randomBytes(8).toString('hex')}`);
  writeFileSync(temporary, text, { flag: 'wx', mode: 0o600 });
  const create = (how: () => void): boolean | undefined => {
    try {
      how();
      return true;
    } catch (error) {
      return codeOf(error) === 'EEXIST' ? false : undefined;
    }
  };
  try {
    // Some file systems have no hard links.
    const created = create(() => linkSync(temporary, path)) ?? create(() => writeFileSync(path, text, { flag: 'wx', mode: 0o600 }));
    // Windows refuses for a moment while somebody else removes the file. The caller looks again.
    return created ?? false;
  } finally {
    rmSync(temporary, { force: true });
  }
}

/**
 * Makes `me` the owner: of a folder without a lock, or in place of `gone`, whose process has ended. False when
 * somebody else was faster, so the caller looks again.
 *
 * Two starters may find the same dead owner. Moving its lock away would then move the lock of whoever was
 * faster. So a starter first creates `owner.lock.<nonce of the dead one>`, which only one of them can, checks
 * that the lock is still that one, and replaces it. If it dies in between, its own nonce is the next to claim.
 */
export async function takeLock(home: string, me: Owner, gone?: Owner): Promise<boolean> {
  const lock = join(home, LOCK);
  const text = JSON.stringify({ v: 1, ...me });
  if (!gone) return createWhole(lock, text);
  for (let dead = gone; ; ) {
    const claim = join(home, `${LOCK}.${dead.nonce}`);
    if (createWhole(claim, text)) {
      if ((await readOwner(home))?.nonce !== gone.nonce) {
        rmSync(claim, { force: true });
        return false;
      }
      try {
        const temporary = join(home, `${LOCK}.tmp-${me.nonce}`);
        writeFileSync(temporary, text, { mode: 0o600 });
        replaceFile(temporary, lock);
      } catch (error) {
        // Nobody else could take over as long as this process runs.
        rmSync(claim, { force: true });
        throw error;
      }
      return true;
    }
    const other = await read(claim);
    if (!other || (seemsAlive(other) && !(await isReplaced(other)))) return false;
    dead = other;
  }
}

/**
 * What starters before this one left behind. Only for the owner: while it runs, none of it is of use. The
 * temporary file of a starter that is at work is young.
 */
export function clearClaims(home: string): void {
  for (const name of readdirSync(home).filter((other) => other.startsWith(`${LOCK}.`))) {
    const path = join(home, name);
    const isOld = () => Date.now() - (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? Infinity) > 60_000;
    if (isNonce(name.slice(LOCK.length + 1)) || isOld()) rmSync(path, { force: true });
  }
}

/** The last thing an engine does. If it fails, the next one finds a lock without a process. */
export async function releaseLock(home: string, me: Owner): Promise<void> {
  try {
    if ((await readOwner(home))?.nonce === me.nonce) rmSync(join(home, LOCK), { force: true });
  } catch {
    // See above.
  }
}
