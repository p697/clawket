import { closeSync, constants, fsyncSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { basename, dirname } from 'node:path';

export type Json = Record<string, unknown>;

export const isJson = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Something about a file that `Host` and `clawket doctor` have to report. */
export interface Trouble {
  file: string;
  /**
   * `broken`: it was damaged and has been set aside as `kept`. `newer`: a newer engine wrote it and this one
   * may not open it. `unsaved`: the last write failed, so the disk is behind. `exposed`: the folder itself
   * could not be closed to the other users of the computer.
   */
  what: 'broken' | 'newer' | 'unsaved' | 'exposed';
  kept?: string;
}

/** `v` is the format this code writes. A reader of format `min` or later may open it. */
export interface Format {
  v: number;
  min: number;
}

const wait = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

/** Windows refuses for some milliseconds while a virus scanner or another program holds a file. */
function patiently<T>(work: () => T, platform: NodeJS.Platform = process.platform): T {
  for (let left = platform === 'win32' ? 20 : 0; ; left -= 1) {
    try {
      return work();
    } catch (error) {
      if (left === 0 || !['EPERM', 'EACCES', 'EBUSY'].includes(codeOf(error))) throw error;
      wait(25);
    }
  }
}

export const replaceFile = (from: string, to: string, platform?: NodeJS.Platform): void => patiently(() => renameSync(from, to), platform);
/** A file that is only held for a moment must not count as damaged. */
export const readWhole = (path: string, platform?: NodeJS.Platform): string => patiently(() => readFileSync(path, 'utf8'), platform);
/** For files that do no harm when they stay: whoever holds one must not stop an engine. */
export function removeFile(path: string, platform?: NodeJS.Platform): void {
  try {
    patiently(() => rmSync(path, { force: true }), platform);
  } catch {
    // The next engine tries again.
  }
}

export const codeOf = (error: unknown): string => String((error as NodeJS.ErrnoException | undefined)?.code ?? '');

/** Whole or not at all: after a crash at any point the file has either its old content or this one. */
export function writeWhole(path: string, text: string): void {
  const temporary = `${path}.tmp`;
  const file = openSync(temporary, 'w', 0o600);
  try {
    const data = Buffer.from(text);
    for (let at = 0; at < data.length; ) at += writeSync(file, data, at);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  replaceFile(temporary, path);
  syncFolder(dirname(path));
}

/** Without this a power failure can undo the rename. Windows has no such call and some file systems refuse it. */
function syncFolder(folder: string): void {
  if (process.platform === 'win32') return;
  try {
    const file = openSync(folder, constants.O_RDONLY);
    try {
      fsyncSync(file);
    } finally {
      closeSync(file);
    }
  } catch {
    // The rename itself is done.
  }
}

type Read = { state: 'missing' | 'broken' | 'newer' } | { state: 'ok'; data: Json };

const isCount = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;

/**
 * One JSON file of the engine: its versions, its last good copy and what happens when it is damaged. Fields
 * this version does not know survive a rewrite, so an older engine can work on after a newer one.
 */
export class VersionedFile {
  readonly troubles: Trouble[] = [];
  /** Where the data came from. After anything but `file`, the newest changes may be missing. */
  readonly from: 'file' | 'backup' | 'nothing';
  readonly data: Json | undefined;
  private kept: Json = {};
  private locked = false;
  private isEnded = false;

  constructor(
    private readonly path: string,
    private readonly format: Format,
    /** Whether the parts this engine needs are there. */
    private readonly fits: (data: Json) => boolean,
  ) {
    const main = this.open(path);
    const backup = main.state === 'missing' || main.state === 'broken' ? this.open(this.backup) : undefined;
    if (main.state === 'newer' || backup?.state === 'newer') {
      this.locked = true;
      this.report('newer');
    }
    const found = main.state === 'ok' ? main : backup?.state === 'ok' ? backup : undefined;
    this.from = !found ? 'nothing' : found === main ? 'file' : 'backup';
    this.data = found?.data;
    this.kept = found?.data ?? {};
  }

  /**
   * Throws when the disk does not take it, and always for a file of a newer engine. The copy is written second
   * and with the same content, so it is never older than the change before the last.
   */
  write(data: Json): void {
    if (this.locked) throw new Error(`${basename(this.path)} was written by a newer engine`);
    if (this.isEnded) throw new Error(`${basename(this.path)} belongs to the next engine`);
    const next: Json = {
      ...this.kept,
      ...data,
      v: Math.max(this.format.v, isCount(this.kept.v) ? this.kept.v : 0),
      min: Math.max(this.format.min, isCount(this.kept.min) ? this.kept.min : 0),
    };
    const text = JSON.stringify(next);
    try {
      writeWhole(this.path, text);
    } catch (error) {
      this.report('unsaved');
      throw error;
    }
    this.kept = next;
    const unsaved = this.troubles.findIndex((trouble) => trouble.what === 'unsaved');
    if (unsaved >= 0) this.troubles.splice(unsaved, 1);
    try {
      writeWhole(this.backup, text);
    } catch {
      // The file itself is good; the next write tries again.
    }
  }

  /** Before the lock is released. A late write would undo what the next engine has written since. */
  end(): void {
    this.isEnded = true;
  }

  private get backup(): string {
    return `${this.path}.bak`;
  }

  private open(path: string): Read {
    let text: string;
    try {
      text = readWhole(path);
    } catch (error) {
      return codeOf(error) === 'ENOENT' ? { state: 'missing' } : this.setAside(path);
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return this.setAside(path);
    }
    if (!isJson(data) || !isCount(data.v) || !isCount(data.min)) return this.setAside(path);
    if (data.min > this.format.v) return { state: 'newer' };
    return this.fits(data) ? { state: 'ok', data } : this.setAside(path);
  }

  /** A damaged file is evidence and may still be repaired by hand, so it is renamed and never deleted. */
  private setAside(path: string): Read {
    const kept = `${path}.broken-${Date.now()}`;
    try {
      replaceFile(path, kept);
      this.report('broken', basename(kept));
    } catch {
      this.report('broken');
    }
    return { state: 'broken' };
  }

  private report(what: Trouble['what'], kept?: string): void {
    const file = basename(this.path);
    if (what === 'unsaved' && this.troubles.some((trouble) => trouble.what === what)) return;
    this.troubles.push({ file, what, ...(kept === undefined ? {} : { kept }) });
  }
}
