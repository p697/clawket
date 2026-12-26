import { build } from 'esbuild';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import electron from 'electron';

const demo = process.argv.includes("--demo");
const inspect = demo && process.argv.includes("--check");
const home = mkdtempSync(join(tmpdir(), 'clawket-client-'));
try {
  const languages = readdirSync('dist/client/page/lang').map(file => file.replace(/\.js$/, ''));
  if (!demo || !process.argv.includes("--built")) await build({
    entryPoints: [demo ? '../../tests/client-engine/desktop-demo.ts' : 'tests/client-smoke.ts'], outfile: demo ? 'dist/client/demo.mjs' : 'dist/client/smoke.mjs',
    bundle: true, platform: 'node', target: 'node22', format: 'esm', external: ['electron', 'ws'],
    define: { CLAWKET_LANGUAGES: JSON.stringify(languages) },
    banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);" },
  });
  const result = spawnSync(electron, [resolve(demo ? 'dist/client/demo.mjs' : 'dist/client/smoke.mjs'), '--user-data-dir=' + home], {
    cwd: home, encoding: 'utf8', timeout: demo && !inspect ? undefined : 30_000,
    env: { ...(inspect && { CLAWKET_DEMO_CHECK: resolve("dist/client/demo.png") }), HOME: home, USERPROFILE: home, PATH: '', SystemRoot: process.env.SystemRoot ?? '', TMPDIR: home, LANG: demo ? 'zh_CN.UTF-8' : 'en_US.UTF-8' },
  });
  if (result.error) throw new Error(result.error.message + "\n" + result.stderr);
  if (result.status !== 0 || (!demo && !result.stdout.includes('Client page ready.'))) throw new Error(result.stderr || result.stdout || 'Client window failed');
  console.log(result.stdout.trim());
} finally { rmSync(home, { recursive: true, force: true }); }
