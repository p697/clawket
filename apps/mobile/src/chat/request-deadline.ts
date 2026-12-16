/** Some Agents omit the deadline. Their live request list remains authoritative. */
export function requestExpired(expiresAtMs: number | null | undefined, now: number) {
  return expiresAtMs != null && expiresAtMs <= now;
}
