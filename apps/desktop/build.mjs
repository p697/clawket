import { build } from 'esbuild';
import palette from '../mobile/src/theme/monochrome.json' with { type: 'json' };
import { copyFile, cp, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const web = process.argv.includes('--web');
const out = web ? 'dist/web' : 'dist/public';
await mkdir(out, { recursive: true });
if (!web) await copyFile('../mobile/assets/icon-512.png', 'dist/icon.png');
// The menu-bar and tray cat, drawn by tray-icons.mjs.
if (!web) await cp('assets/tray', 'dist/tray', { recursive: true });
for (const file of ['codex', 'claude-code', 'deepseek-harness', 'hermes', 'openclaw', 'pi']) {
  await copyFile('../mobile/assets/brands/' + file + '.png', join(out, file + '.png'));
}
await copyFile('../mobile/assets/companion/light.svg', join(out, 'cat.svg'));
for (const file of ['breeze.jpg', 'breeze-dusk.jpg']) {
  await copyFile('../mobile/assets/companion/' + file, join(out, file));
}
await copyFile('index.html', join(out, 'index.html'));

// Deliver the same neutral colors as Mobile before the renderer starts, even with script disabled.
function tokens(colors) {
  return (
    ':root{' +
    Object.entries(colors)
      .map(([key, value]) => '--' + key + ':' + value)
      .join(';') +
    '}'
  );
}
await build({
  entryPoints: { ui: web ? 'src/web.tsx' : 'src/renderer.tsx' },
  bundle: true,
  outdir: out,
  banner: { css: tokens(palette.light) + '@media(prefers-color-scheme:dark){' + tokens(palette.dark) + '}' },
  minify: true,
  jsx: 'automatic',
  target: 'es2022',
});
if (!web) {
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
}
