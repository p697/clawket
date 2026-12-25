/** Whether something read at `at` may still be used. A clock set back must not keep an old answer alive. */
export function isFresh(at: number, limitMs: number): boolean {
  const age = Date.now() - at;
  return age >= 0 && age < limitMs;
}
