import { setTimeout as delay } from 'node:timers/promises';

/** A Registry lookup that has not reached every region yet answers the same 404 for a moment. */
const CONFIRM_GONE_MS = 2_000;

/**
 * Runs a refresh of the saved registration. Resolves to null only when the Registry says twice, a
 * moment apart, that it does not exist: replacing a good one would disconnect every paired phone.
 */
export async function unlessGone<T>(refresh: () => Promise<T>, isGone: (error: unknown) => boolean, confirmMs = CONFIRM_GONE_MS): Promise<T | null> {
  try { return await refresh(); } catch (error) { if (!isGone(error)) throw error; }
  await delay(confirmMs);
  try { return await refresh(); } catch (error) { if (!isGone(error)) throw error; }
  return null;
}
