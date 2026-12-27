// The browser checks of the page: `node tests/browser/run.mjs [name] [--shots=dir]`.
// Builds the scripted page, then runs every `*.check.mjs` beside this file in Electron, one after the other.
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPage } from '../../build.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const LONGEST_MS = 8 * 60_000;
const words = process.argv.slice(2).filter((word) => !word.startsWith('--'));
const shots = process.argv.find((word) => word.startsWith('--shots='))?.slice('--shots='.length);
const checks = readdirSync(HERE).filter((file) => file.endsWith('.check.mjs') && words.every((word) => file.startsWith(word)));
if (!checks.length) throw new Error(`No browser check ${words.join(' ')}`);

const folder = mkdtempSync(path.join(tmpdir(), 'clawket-ui-'));
let failed = 0;
try {
  const entry = 'tests/scripted/main.tsx';
  if (checks.includes('experience.check.mjs') || checks.includes('wallpaper.check.mjs')) {
    await buildPage({ target: 'phone', entry: 'tests/scripted/experience.ts', out: path.join(folder, 'experience') });
  }
  const relay = 'relay.invalid';
  await buildPage({ target: 'phone', out: path.join(folder, 'phone') });
  await buildPage({ target: 'web', relay, out: path.join(folder, 'web') });
  await buildPage({ target: 'phone', entry, out: path.join(folder, 'phone-scripted') });
  await buildPage({ target: 'web', relay, entry, out: path.join(folder, 'web-scripted') });
  if (shots) mkdirSync(path.resolve(shots), { recursive: true });
  const electron = process.env.CLAWKET_TEST_ELECTRON || createRequire(import.meta.url)('electron');
  for (const check of checks) {
    const profile = path.join(folder, `profile-${check}`);
    const child = spawn(electron, [
      '--disable-gpu', `--user-data-dir=${profile}`,
      // A CI container has no user namespace for the sandbox. The page is our own.
      ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox'] : []),
      path.join(HERE, check),
      // After a crash macOS would ask whether to open the windows again, and wait for an answer.
      '-ApplePersistenceIgnoreState', 'YES',
    ], {
      stdio: 'inherit', timeout: LONGEST_MS,
      env: { ...process.env, CLAWKET_PAGES: folder, CLAWKET_SHOTS: shots ? path.resolve(shots) : '' },
    });
    const [code, signal] = await once(child, 'close');
    if (code !== 0) {
      failed += 1;
      console.error(`${check} failed (${signal ?? code})`);
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true, maxRetries: 3 });
}
console.log(`browser checks: ${checks.length - failed} of ${checks.length} passed`);
process.exitCode = failed ? 1 : 0;
