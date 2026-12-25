import { spawn, type ChildProcess } from 'node:child_process';
import { join } from 'node:path';
import { build } from 'esbuild';
import { afterEach } from 'vitest';

const children: ChildProcess[] = [];
/** Only processes started here are ever ended here. */
afterEach(async () => {
  await Promise.all(children.splice(0).map((child) => (hasEnded(child) ? undefined : new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
    child.kill('SIGKILL');
  }))));
});

const hasEnded = (child: ChildProcess) => child.exitCode !== null || child.signalCode !== null;

/** Builds one of the programs in this folder, so that a test can run it as real processes. */
export async function buildScript(name: string, folder: string): Promise<string> {
  const outfile = join(folder, `${name}.mjs`);
  await build({
    entryPoints: [join(__dirname, `${name}.ts`)], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20.3', logLevel: 'silent',
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  });
  return outfile;
}

export function start(script: string, args: readonly string[]): ChildProcess {
  const child = spawn(process.execPath, [script, ...args], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  children.push(child);
  return child;
}

/** The signal or code it ended with. */
export const ended = (child: ChildProcess): Promise<string | number> =>
  new Promise((resolve) => {
    if (hasEnded(child)) resolve(child.signalCode ?? child.exitCode!);
    else child.once('exit', (code, signal) => resolve(signal ?? code!));
  });
