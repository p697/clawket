import type { BigIntStats } from 'node:fs';

/**
 * Whether two looks at a path met the same file. Only for `lstat` with `bigint: true`: a file number of Windows does
 * not fit a plain number, and two files made one after the other then look like one.
 */
export const isSameFile = (a: BigIntStats, b: BigIntStats): boolean => a.ino === b.ino && a.dev === b.dev;
