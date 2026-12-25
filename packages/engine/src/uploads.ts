import { createHash } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, statSync, writeSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Refused, type Outgoing, type Params, type Result } from '@clawket/inbox';
import { codeOf, removeFile, replaceFile } from './store/files';

/** One file for an Agent, and all that wait here together. */
const LARGEST = 100 * 1024 * 1024;
const MOST = 10 * LARGEST;
const KEPT = 24 * 60 * 60 * 1000;

/** Whose files a message names. */
type Sender = { device: string; files?: readonly Outgoing[] };

const sizeOf = (path: string): number => statSync(path, { throwIfNoEntry: false })?.size ?? 0;

/**
 * Files on their way from a device to an Agent, in parts. Each belongs to the device that sent it. It is there for a
 * day, restarts included, and for as long as a message that has not been settled names it.
 */
export class Uploads {
  private readonly folder: string;

  constructor(
    home: string,
    /** Every message that waits, or may not have arrived. */
    private readonly waiting: () => readonly Sender[],
    private readonly now: () => number = Date.now,
  ) {
    this.folder = join(home, 'uploads');
    mkdirSync(this.folder, { recursive: true, mode: 0o700 });
    this.sweep();
  }

  /** Takes the part that comes next. Any other changes nothing, and the answer says where to go on. */
  put(device: string, { at, data, id, size }: Params<'upload'>): Result<'upload'> {
    if (typeof id !== 'string' || !id || typeof data !== 'string' || !Number.isSafeInteger(size) || size < 0) throw new Refused({ say: 'error.other' });
    if (size > LARGEST) throw new Refused({ say: 'error.tooLarge' });
    const whole = join(this.folder, nameOf(device, id));
    if (existsSync(whole)) return { have: sizeOf(whole) };
    const part = `${whole}.part`;
    const have = sizeOf(part);
    const bytes = Buffer.from(data, 'base64');
    if (at !== have || (bytes.length === 0 && size > 0)) return { have };
    if (have + bytes.length > size) throw new Refused({ say: 'error.other' });
    if (have === 0) {
      this.sweep();
      if (this.names().reduce((sum, name) => sum + sizeOf(join(this.folder, name)), size) > MOST) throw new Refused({ say: 'error.tooLarge' });
    }
    const isWhole = have + bytes.length === size;
    const file = openSync(part, 'a', 0o600);
    try {
      // What a full disk cuts off is not counted, so the next part goes on from there.
      for (let done = 0; done < bytes.length; ) done += writeSync(file, bytes, done);
      if (isWhole) fsyncSync(file);
    } finally {
      closeSync(file);
    }
    if (isWhole) replaceFile(part, whole);
    return { have: have + bytes.length };
  }

  /** The size of one that is there whole. */
  size(device: string, id: string): number | undefined {
    const path = join(this.folder, nameOf(device, id));
    return existsSync(path) ? sizeOf(path) : undefined;
  }

  async load(device: string, id: string): Promise<Uint8Array> {
    try {
      return await readFile(join(this.folder, nameOf(device, id)));
    } catch (error) {
      if (codeOf(error) === 'ENOENT') throw new Refused({ say: 'error.uploadGone' });
      throw error;
    }
  }

  private names(): string[] {
    return readdirSync(this.folder);
  }

  private sweep(): void {
    const named = new Set(this.waiting().flatMap(({ device, files = [] }) =>
      files.flatMap((file) => ('upload' in file ? [nameOf(device, file.upload)] : []))));
    for (const name of this.names()) {
      const path = join(this.folder, name);
      if (!named.has(name) && (statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0) < this.now() - KEPT) removeFile(path);
    }
  }
}

/** The device chose the id, so it is no part of a path, and no other device finds what is under it. */
const nameOf = (device: string, id: string): string => createHash('sha256').update(JSON.stringify([device, String(id)])).digest('hex');
