/** An engine outage never takes down either Bridge. One start at a time, independent of service restarts. */
export function superviseEngine(
  check: () => Promise<boolean>,
  warn: (message: string) => void,
): () => void {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let healthy: number | undefined;
  let retry = 1_000;
  async function tick(): Promise<void> {
    let wait = 30_000;
    try {
      if (await check()) {
        healthy ??= Date.now();
        if (Date.now() - healthy >= 300_000) retry = 1_000;
      } else {
        retry = 1_000;
        healthy = undefined;
      }
    } catch {
      healthy = undefined;
      wait = retry;
      retry = Math.min(60_000, retry * 2);
      if (!stopped) warn('Clawket engine unavailable. Retrying in ' + wait / 1000 + 's.');
    }
    if (!stopped) timer = setTimeout(() => { void tick(); }, wait);
  }
  void tick();
  return () => { stopped = true; clearTimeout(timer); };
}
