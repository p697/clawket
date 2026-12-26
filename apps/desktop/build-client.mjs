import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { buildPage } from '../../packages/ui/build.mjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const outdir = 'dist/client';
const { languages } = await buildPage({ target: 'desktop', out: fileURLToPath(new URL('./dist/client/page', import.meta.url)) });
const options = {
  bundle: true,
  platform: 'node',
  target: 'node22',
  external: ['electron', 'ws', 'bufferutil', 'utf-8-validate', '@anthropic-ai/claude-agent-sdk'],
};
await build({
  ...options,
  entryPoints: ['src/client/main.ts', 'src/client/engine.ts'],
  outdir, format: 'esm', outExtension: { '.js': '.mjs' },
  define: { CLAWKET_LANGUAGES: JSON.stringify(languages) },
  banner: { js: "import { createRequire as makeRequire } from 'node:module'; const require = makeRequire(import.meta.url);" },
  plugins: [{
    name: 'bridge-sources',
    setup(context) {
      context.onResolve({ filter: /^@clawket\/bridge-runtime\/engine$/ }, () =>
        ({ path: fileURLToPath(new URL('../../packages/bridge-runtime/src/engine.ts', import.meta.url)) }));
      context.onResolve({ filter: /^@clawket\/bridge-core$/ }, () =>
        ({ path: fileURLToPath(new URL('../../packages/bridge-core/src/index.ts', import.meta.url)) }));
    },
  }],
});
await build({ ...options, entryPoints: ['src/client/preload.ts'], outfile: outdir + '/preload.cjs', format: 'cjs' });
