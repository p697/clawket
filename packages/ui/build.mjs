// Builds the client page: `node build.mjs [--target=phone|desktop|web] [--out=dir] [--relay=host]`.
import { build } from 'esbuild';
import { copyFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { policyOf } from './csp.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
// Owned by the phone app until they move to packages/inbox. Read here, so that no source imports the phone.
const PHONE = path.join(HERE, '../../apps/mobile');
const PALETTE = path.join(PHONE, 'src/theme/monochrome.json');
const CAT = path.join(PHONE, 'src/brand/companion.json');
const LOCALES = path.join(PHONE, 'src/i18n/supported-locales.js');
const CATALOGS = [path.join(HERE, '../inbox/src/locales'), path.join(HERE, 'src/locales')];
/** Name in `img/`, as `asset()` takes it, and where the picture is in the phone's assets. */
const PICTURES = {
  'icon.png': 'icon-512.png',
  ...Object.fromEntries(
    ['claude-code', 'codex', 'deepseek-harness', 'hermes', 'openclaw', 'pi'].map((name) => [`${name}.png`, `brands/${name}.png`]),
  ),
};
const OUTPUT = ['index.html', 'ui.js', 'ui.css', 'headers.json', 'licenses.txt', 'img', 'lang'];
const VIEWPORT = {
  phone: 'width=device-width,initial-scale=1,minimum-scale=1,maximum-scale=1,viewport-fit=cover',
  desktop: 'width=device-width,initial-scale=1',
  web: 'width=device-width,initial-scale=1',
};

const readJson = async (file) => JSON.parse(await readFile(file, 'utf8'));

/** The page is drawn in the colors of the system before a script says otherwise. */
function paletteCss({ light, dark }) {
  const block = (colors) => `{${Object.entries(colors).map(([name, value]) => `--${name}:${value}`).join(';')}}`;
  if (!light?.canvas || !dark?.canvas) throw new Error(`${PALETTE} has no light and dark colors`);
  return `:root${block(light)}:root[data-theme=dark]${block(dark)}`
    + `@media(prefers-color-scheme:dark){:root:not([data-theme])${block(dark)}}`;
}

/** One script per language with both catalogs, because a page opened from a file may not fetch. */
async function writeWords(out, languages) {
  await mkdir(path.join(out, 'lang'), { recursive: true });
  await Promise.all(languages.map(async ({ code }) => {
    const [codes, page] = await Promise.all(CATALOGS.map((folder) => readJson(path.join(folder, `${code}.json`))));
    const words = JSON.stringify({ language: code, phrases: { ...codes, ...page } });
    await writeFile(path.join(out, 'lang', `${code}.js`), `window.clawketWords=${words}\n`);
  }));
}

/** The licenses of every npm package that ended up in the script. */
async function writeNotices(out, metafile) {
  // Input files can belong to trees that esbuild discarded (e.g. the syntax parser behind a URL helper).
  const bundled = Object.values(metafile.outputs).flatMap(({ inputs }) =>
    Object.entries(inputs).filter(([, info]) => info.bytesInOutput > 0).map(([file]) => file));
  const folders = new Set(bundled
    .map((file) => /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(file.split(path.sep).join('/'))?.[1])
    .filter(Boolean));
  if (!folders.size) throw new Error('The build bundled no npm package, not even React');
  const notices = await Promise.all([...folders].sort().map(async (folder) => {
    const where = path.resolve(HERE, folder);
    const { name, version } = await readJson(path.join(where, 'package.json'));
    const file = (await readdir(where)).find((entry) => /^licen[cs]e/i.test(entry));
    if (!file) throw new Error(`${name} has no license file`);
    return `${name} ${version}\n\n${(await readFile(path.join(where, file), 'utf8')).trim()}\n`;
  }));
  await writeFile(path.join(out, 'licenses.txt'), notices.join(`\n${'-'.repeat(72)}\n\n`));
}

/**
 * `entry` is the product page, or for the browser checks the page with the scripted source.
 * @param {{ target?: string, out?: string, relay?: string, entry?: string }} [options]
 */
export async function buildPage({ target = 'phone', out = path.join(HERE, 'dist'), relay, entry = 'src/main.tsx' } = {}) {
  const policy = policyOf(target, relay);
  const languages = createRequire(import.meta.url)(LOCALES).SUPPORTED_LOCALES.map(({ code, rtl }) => ({ code, ...(rtl && { rtl }) }));
  if (!languages.length) throw new Error(`${LOCALES} lists no language`);
  // Never the whole folder: `--out` may name one that holds more than this page.
  await Promise.all(OUTPUT.map((name) => rm(path.join(out, name), { recursive: true, force: true })));
  await mkdir(path.join(out, 'img'), { recursive: true });
  const { metafile } = await build({
    absWorkingDir: HERE,
    entryPoints: { ui: entry },
    outdir: out,
    bundle: true,
    format: 'iife',
    jsx: 'automatic',
    minify: true,
    metafile: true,
    legalComments: 'none',
    target: ['safari16.4', 'chrome111'],
    define: {
      'process.env.NODE_ENV': '"production"',
      CLAWKET_LANGUAGES: JSON.stringify(languages),
      CLAWKET_PICTURES: JSON.stringify(Object.keys(PICTURES)),
      CLAWKET_CAT: JSON.stringify(await readJson(CAT)),
    },
    banner: { css: paletteCss(await readJson(PALETTE)) },
    logLevel: 'warning',
  });
  const head = `${target === 'phone' ? `<meta http-equiv="Content-Security-Policy" content="${policy}">\n` : ''}<meta name="viewport" content="${VIEWPORT[target]}">`;
  const html = await readFile(path.join(HERE, 'index.html'), 'utf8');
  if (!html.includes('<!--head-->')) throw new Error('index.html has no place for the head');
  await writeFile(path.join(out, 'index.html'), html.replace('<!--head-->', head));
  // Desktop and web answer with headers, which carry more than a <meta> may.
  if (target !== 'phone') await writeFile(path.join(out, 'headers.json'), JSON.stringify({ 'Content-Security-Policy': policy }));
  await Promise.all(Object.entries(PICTURES).map(([name, from]) => copyFile(path.join(PHONE, 'assets', from), path.join(out, 'img', name))));
  await writeWords(out, languages);
  await writeNotices(out, metafile);
  const script = Object.entries(metafile.outputs).find(([file]) => file.endsWith('ui.js'))[1].bytes;
  return { out, target, languages: languages.map(({ code }) => code), pictures: Object.keys(PICTURES), script };
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const option = (name) => process.argv.find((entry) => entry.startsWith(`--${name}=`))?.slice(name.length + 3);
  // Only the separate QA build may include the offline walkthrough. The default product entry never imports it.
  const demo = option('target') === 'phone' && process.env.EXPO_PUBLIC_CLIENT === '1' &&
    process.env.EXPO_PUBLIC_CLIENT_DEMO === '1' && process.env.CLAWKET_OFFICIAL_BUILD === '0';
  const page = await buildPage({
    target: option('target'), out: option('out') && path.resolve(option('out')), relay: option('relay'),
    ...(demo && { entry: 'tests/scripted/experience.ts' }),
  });
  console.log(`client page for ${page.target}: ${Math.round(page.script / 1024)} KB of script, ${page.languages.length} languages, `
    + `${page.pictures.length} pictures in ${path.relative(process.cwd(), page.out) || '.'}`);
}
