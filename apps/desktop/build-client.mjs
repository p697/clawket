import { build } from 'esbuild';
import { writeNotices } from '../../scripts/bundle-notices.mjs';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const outdir = process.argv.find(arg => arg.startsWith('--out='))?.slice(6) ?? 'dist/client';
execFileSync(process.execPath, ['../../packages/ui/build.mjs', '--target=desktop', '--out=' + outdir + '/page'], { stdio: 'inherit' });
const languages = readdirSync(outdir + '/page/lang').map(file => file.replace(/\.js$/, ''));
const options = {
  bundle: true, metafile: true,
  platform: 'node',
  target: 'node22',
  external: ['electron', 'ws', 'bufferutil', 'utf-8-validate', '@anthropic-ai/claude-agent-sdk'],
};
const host = await build({
  ...options,
  entryPoints: ['src/client/main.ts', 'src/client/engine.ts'],
  outdir, format: 'esm', outExtension: { '.js': '.mjs' },
  define: {
    CLAWKET_LANGUAGES: JSON.stringify(languages),
    CLAWKET_PACKAGE_SMOKE: JSON.stringify(process.argv.includes('--offline-smoke')),
    CLAWKET_PREVIEW_RELAY: JSON.stringify(process.argv.includes('--official-mac') ? '' : 'https://clawket-link-preview.clawket.ai'),
    CLAWKET_MAC_UPDATE: JSON.stringify(process.argv.includes('--official-mac')),
  },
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
const preload = await build({ ...options, entryPoints: ['src/client/preload.ts'], outfile: outdir + '/preload.cjs', format: 'cjs' });
await writeNotices(process.cwd(), outdir, host.metafile, preload.metafile);
