import { NOTICE_CHARS } from '@clawket/link/limits';
import { NOTICE_KEEP_S } from './limits';
import type { Service } from './provider';
import { isKeyId, isNumber } from './text';

/**
 * One notification as the computer hands it over. What it says is in `c`, sealed for the phone. The
 * rest is all this Worker, Apple and Google learn: where it goes, whether it makes a sound, and
 * two hashes that only tell which notifications belong together.
 */
export type Notice = {
  /** The phone's address at Apple or Google. */
  token: string;
  /** The id of the key that opens `c`. */
  kid: string;
  c: string;
  badge?: number;
  sound: boolean;
  /** Lights up the screen. */
  loud: boolean;
  thread: string;
  /** One with the same value takes the place of the one before, so a repeated one is never a second one. */
  same: string;
  /** How many seconds it is worth delivering. */
  keep: number;
  /** Shows nothing: it takes back what has been dealt with. */
  tidy: boolean;
} & ({ platform: 'ios'; env: 'production' | 'sandbox' } | { platform: 'android' });

export const serviceOf = (notice: Notice): Service => (notice.platform === 'ios' && notice.env === 'sandbox' ? 'sandbox' : notice.platform);

const isHash = (value: unknown): value is string => typeof value === 'string' && /^[\w-]{1,64}$/.test(value);
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const isTime = (value: unknown): value is number => isNumber(value) && value >= 1 && value <= NOTICE_KEEP_S;
const isSealed = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= NOTICE_CHARS && /^[\w-]+$/.test(value);

const IOS_TOKEN = /^[0-9a-f]{64,200}$/;
const ANDROID_TOKEN = /^[\w:-]{100,400}$/;

/** Copies the known fields. Nothing is guessed: a wrong environment would lose every notification without a word. */
export function readNotice(value: unknown): Notice | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { platform, env, token, kid, c, badge, sound, loud, thread, same, keep, tidy = false } = value as Record<string, unknown>;
  if (typeof token !== 'string' || !isKeyId(kid) || !isSealed(c) || !isHash(thread) || !isHash(same)) return undefined;
  if (!isFlag(sound) || !isFlag(loud) || !isFlag(tidy) || !isTime(keep)) return undefined;
  if (badge !== undefined && !isNumber(badge)) return undefined;
  const rest = { token, kid, c, sound, loud, thread, same, keep, tidy, ...(badge === undefined ? {} : { badge }) };
  if (platform === 'ios' && (env === 'production' || env === 'sandbox') && IOS_TOKEN.test(token)) return { platform, env, ...rest };
  if (platform === 'android' && ANDROID_TOKEN.test(token)) return { platform, ...rest };
  return undefined;
}
