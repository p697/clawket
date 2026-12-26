import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const UI = join(import.meta.dirname, '../../../packages/ui');

/** Build the reference package from this checkout. No code outside the compiled page enters the phone. */
export function withPhonePage(action) {
  const folder = mkdtempSync(join(tmpdir(), 'clawket-page-'));
  try {
    execFileSync(process.execPath, [join(UI, 'build.mjs'), '--target=phone', '--out=' + folder], { stdio: 'inherit' });
    validatePhonePage(folder);
    return action(folder);
  } finally {
    rmSync(folder, { force: true, recursive: true });
  }
}

function contents(folder, prefix = '') {
  const files = [];
  for (const item of readdirSync(join(folder, prefix), { withFileTypes: true })) {
    const name = prefix + item.name;
    if (item.isDirectory()) files.push(...contents(folder, name + '/'));
    else if (item.isFile()) files.push(name);
    else throw new Error('Unexpected entry in phone page: ' + name);
  }
  return files.sort();
}

export function validatePhonePage(folder) {
  const files = contents(folder);
  const read = (file) => readFileSync(join(folder, file), 'utf8');
  const html = read('index.html');
  const policy = /<head>\s*<meta http-equiv="Content-Security-Policy" content="([^"]+)">/.exec(html)?.[1];
  const required = [
    "default-src 'none'", 'script-src file:', "style-src file: 'unsafe-inline'", 'img-src file: data: blob:',
    'media-src blob: data:', 'connect-src ws: wss:', "frame-src 'none'", "object-src 'none'", "base-uri 'none'",
    "form-action 'none'",
  ];
  if (policy !== required.join('; ')) throw new Error('Missing or unsafe phone CSP');
  if (!html.includes('<script src="ui.js"></script>') || !html.includes('<link rel="stylesheet" href="ui.css">')
      || /<script(?! src="ui\.js"><\/script>)|\b(?:href|src)=(?!"(?:ui\.css|ui\.js|img\/icon\.png)")|<base\b|interactive-widget/i.test(html)) {
    throw new Error('Expected only the packaged classic script, style and icon');
  }
  if (!read('ui.js').trim() || !read('licenses.txt').trim() || !read('img/icon.png').length
      || !files.some((file) => file.startsWith('lang/'))) throw new Error('Incomplete phone bundle');
  const css = read('ui.css');
  if (!css.trim() || /@import\b|@font-face\b|\b(?:anchor-size|calc-size|light-dark)\(|url\(\s*['"]?(?:https?:|\/)/i.test(css)) {
    throw new Error('Missing, remote or unsupported phone style');
  }
  return files;
}

export function checkClientBundle(folder, reference) {
  const expected = validatePhonePage(reference);
  const actual = validatePhonePage(folder);
  if (JSON.stringify(expected) !== JSON.stringify(actual)) throw new Error('Phone bundle has different files');
  for (const file of expected) {
    const bytes = readFileSync(join(reference, file));
    if (!bytes.length || !bytes.equals(readFileSync(join(folder, file)))) {
      throw new Error('Phone bundle has stale or empty ' + file);
    }
  }
  console.log('Verified ' + expected.length + ' packaged phone files against current sources.');
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  if (process.argv.length !== 3) throw new Error('Expected path to the client directory in the app');
  withPhonePage((reference) => checkClientBundle(process.argv[2], reference));
}
