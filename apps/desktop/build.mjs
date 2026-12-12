import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const out = 'dist/public';
await mkdir(out, { recursive: true });
await copyFile('../mobile/assets/icon-512.png', 'dist/icon.png');
for (const file of ['codex', 'claude-code', 'deepseek-harness', 'hermes', 'openclaw', 'pi']) {
  await copyFile('../mobile/assets/brands/' + file + '.png', join(out, file + '.png'));
}
await copyFile('../mobile/assets/companion/light.svg', join(out, 'cat.svg'));
await copyFile('index.html', join(out, 'index.html'));
await build({
  entryPoints: ['src/ui.tsx'],
  bundle: true,
  outdir: out,
  minify: true,
  jsx: 'automatic',
  target: 'es2022',
});
const node = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  format: 'esm',
  banner: {
    js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);",
  },
};
await build({
  ...node,
  entryPoints: ['src/child.ts'],
  outfile: 'dist/child.mjs',
  external: ['./host.mjs'],
});
await build({
  ...node,
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.mjs',
  external: ['electron', './host.mjs'],
});
await build({
  ...node,
  entryPoints: ['../bridge-cli/src/desktop/host.ts'],
  outfile: 'dist/host.mjs',
  alias: {
    '@clawket/bridge-runtime': '../../packages/bridge-runtime/src/index.ts',
    '@clawket/bridge-core': '../../packages/bridge-core/src/index.ts',
  },
  external: ['@anthropic-ai/claude-agent-sdk', 'bufferutil', 'utf-8-validate'],
});
