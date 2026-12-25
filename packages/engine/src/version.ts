import { version } from '../package.json';

/** The only version that is compared between engines. Product versions never are. */
export const VERSION: string = version;
/** The loopback API. A client attaches whatever the number is and goes by `Host.can`. */
export const API = 1;

const numbers = (version: string): number[] | undefined => /^(\d+)\.(\d+)\.(\d+)$/.exec(version)?.slice(1).map(Number);

/** Strictly newer. With a version that is not three numbers, no engine ever replaces another. */
export function isNewer(one: string, other: string): boolean {
  const [a, b] = [numbers(one), numbers(other)];
  if (!a || !b) return false;
  const at = a.findIndex((number, place) => number !== b[place]);
  return at >= 0 && a[at]! > b[at]!;
}
