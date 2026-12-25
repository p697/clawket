import { closeSync, constants, fstatSync, lstatSync, openSync, realpathSync, type BigIntStats } from 'node:fs';

/** Windows numbers a volume in 64 bits or in the last 32 of them, and a path and an open file may differ in that. */
const volume = ({ dev }: BigIntStats): bigint => (process.platform === 'win32' ? BigInt.asUintN(32, dev) : dev);
const isSame = (a: BigIntStats, b: BigIntStats): boolean => volume(a) === volume(b) && a.ino === b.ino;

/**
 * Opens a file whose path was checked before, and only that file. `path` is the result of
 * `realpathSync.native`: between the check and the opening, the file or a folder on the way to it could be
 * replaced by a link that leads elsewhere. The caller closes `fd` and reads from nothing else.
 */
export function openSafely(
  path: string,
  open: (path: string, flags: number) => number = openSync,
): { fd: number; size: number } | undefined {
  let fd: number | undefined;
  try {
    const before = lstatSync(path, { bigint: true });
    if (!before.isFile()) return undefined;
    // Windows knows neither flag, so there the comparisons below carry it alone. Without NONBLOCK, a pipe put
    // in place of the file would block the engine.
    fd = open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(fd, { bigint: true });
    const after = lstatSync(path, { bigint: true });
    if (opened.isFile() && isSame(before, opened) && isSame(opened, after) && realpathSync.native(path) === path) {
      const found = { fd, size: Number(opened.size) };
      fd = undefined;
      return found;
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}
