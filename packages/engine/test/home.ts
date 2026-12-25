import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'vitest';

const made: string[] = [];
afterEach(() => {
  for (const home of made.splice(0)) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** An engine folder of its own, removed after the test. */
export function temporaryHome(): string {
  const home = mkdtempSync(join(tmpdir(), 'clawket-engine-'));
  made.push(home);
  return home;
}

export const names = (home: string): string[] => readdirSync(home).sort();
