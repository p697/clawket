// Build in an empty directory: neither the checkout nor a previous demo belongs in the app.
import { packager } from '@electron/packager';
import { build } from 'esbuild';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import sharp from 'sharp';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const require = createRequire(import.meta.url);
const { devDependencies, license, clientVersion: version } = require('./package.json');
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Expected a numeric desktop version.');
const windows = process.argv.includes('--windows');
const arch = windows ? 'x64' : process.arch;
const platform = windows ? 'win32' : process.platform;
const mac = platform === 'darwin';
const args = process.argv.slice(2);
const smoke = args.includes('--smoke');
const release = args.includes('--release');
const notarize = release || args.includes('--notarize-preview');
const sign = notarize || args.includes('--signed');
if (args.some(arg => !['--release', '--signed', '--smoke', '--windows', '--notarize-preview'].includes(arg)) || args.length > 1) {
  throw new Error('Choose one of --windows, --smoke, --signed, --notarize-preview, --release or no option for a community build.');
}
if ((!mac && platform !== 'win32') || !['arm64', 'x64'].includes(arch) || (sign && !mac)) {
  throw new Error('Build on macOS or Windows. Developer ID signing is only available on macOS.');
}
const keychainProfile = process.env.CLAWKET_NOTARY_PROFILE;
if (notarize && !keychainProfile) throw new Error('Set CLAWKET_NOTARY_PROFILE to a notarytool Keychain profile.');
const name = release ? 'Clawket' : smoke ? 'Clawket Check' : 'Clawket Preview';
const scratch = mkdtempSync(join(tmpdir(), 'clawket-package-'));
const stage = join(scratch, 'app');
const out = smoke ? join(scratch, 'built') : resolve('dist', [name, version, platform, arch].join('-'));
const command = (exe, args) => execFileSync(exe, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function identity() {
  const found = [...command('security', ['find-identity', '-v', '-p', 'codesigning'])
    .matchAll(/([A-F0-9]{40}) "Developer ID Application:/g)].map(m => m[1]);
  const selected = process.env.CLAWKET_SIGN_IDENTITY || (found.length === 1 && found[0]);
  if (!found.includes(selected)) throw new Error('Select one available Developer ID Application fingerprint with CLAWKET_SIGN_IDENTITY.');
  return selected;
}

async function appIcon() {
  const icon = join(scratch, mac ? 'Clawket.icns' : 'Clawket.ico');
  const image = sharp('../mobile/assets/icon.png');
  if (mac) {
    const icons = join(scratch, 'Clawket.iconset');
    mkdirSync(icons);
    for (const size of [16, 32, 128, 256, 512]) {
      for (const scale of [1, 2]) {
        const file = 'icon_' + size + 'x' + size + (scale === 1 ? '' : '@2x') + '.png';
        await image.clone().resize(size * scale).png().toFile(join(icons, file));
      }
    }
    command('iconutil', ['-c', 'icns', '-o', icon, icons]);
  } else {
    const png = await image.resize(256).png().toBuffer();
    // ICONDIR and one 256 x 256 PNG entry. Width and height zero encode 256.
    const header = Buffer.alloc(22);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(1, 4);
    header.writeUInt16LE(1, 10);
    header.writeUInt16LE(32, 12);
    header.writeUInt32LE(png.length, 14);
    header.writeUInt32LE(header.length, 18);
    writeFileSync(icon, Buffer.concat([header, png]));
  }
  return icon;
}

async function stageRuntime() {
  execFileSync(process.execPath, ['build-client.mjs', '--out=' + stage, ...(release ? ['--official-mac'] : smoke ? ['--offline-smoke'] : [])], { stdio: 'inherit' });
  const copy = (id, files) => {
    const from = dirname(require.resolve(id));
    const to = join(stage, 'node_modules', id);
    mkdirSync(to, { recursive: true });
    for (const file of files) cpSync(join(from, file), join(to, file), { recursive: true });
    return to;
  };
  copy('ws', ['index.js', 'wrapper.mjs', 'lib', 'LICENSE', 'package.json']);
  // Use the user's installed CLI. Never ship the optional Claude Code executable.
  const sdk = '@anthropic-ai/claude-agent-sdk';
  const files = readdirSync(dirname(require.resolve(sdk))).filter(file => file.endsWith('.mjs'));
  const folder = copy(sdk, [...files, 'package.json', 'LICENSE.md', 'manifest.json', 'manifest.zst.json', 'extractFromBunfs.js']);
  await import(pathToFileURL(join(folder, 'sdk.mjs')).href);
  cpSync('../../LICENSE', join(stage, 'LICENSE'));
  if (smoke) {
    const languages = readdirSync(join(stage, 'page/lang')).map(file => file.replace(/\.js$/, ''));
    await build({
      entryPoints: ['tests/client-smoke.ts'], outfile: join(stage, 'smoke.mjs'), format: 'esm',
      bundle: true, platform: 'node', target: 'node22', external: ['electron', 'ws'],
      define: { CLAWKET_LANGUAGES: JSON.stringify(languages) },
      banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
    });
  }
  writeFileSync(join(stage, 'package.json'), JSON.stringify({
    name: 'clawket-desktop', productName: name, version, license, type: 'module', main: smoke ? 'smoke.mjs' : 'main.mjs',
  }));
}

function verifyLaunch(exe) {
  const home = join(scratch, 'profile');
  mkdirSync(home);
  const done = join(home, 'verified');
  // Keep the native tools for process identity and directory ACLs, never the user's Agent paths or credentials.
  const root = process.env.SystemRoot;
  const system = process.platform === 'win32' && root ? {
    SystemRoot: root, windir: root, ComSpec: join(root, 'System32', 'cmd.exe'),
    PATH: [join(root, 'System32'), join(root, 'System32', 'WindowsPowerShell', 'v1.0')].join(';'),
    USERNAME: process.env.USERNAME, USERDOMAIN: process.env.USERDOMAIN,
  } : { PATH: '' };
  const result = spawnSync(exe, ['--user-data-dir=' + home], {
    timeout: 45_000, cwd: home, encoding: 'utf8',
    env: { HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, TMPDIR: home, TMP: home, TEMP: home,
      CLAWKET_ENGINE_HOME: join(home, 'engine'), ...system, LANG: 'en_US.UTF-8', CLAWKET_SMOKE_RESULT: done },
  });
  if (result.status !== 0 || !existsSync(done) || readFileSync(done, 'utf8') !== 'ok') {
    throw new Error(result.error?.message || result.stderr || 'Packaged client did not confirm reload and isolation.');
  }
  console.log('Packaged client verified on ' + platform + '-' + arch + ': sandbox, preload, local source and reload.');
}

function publishableFiles(app) {
  const file = 'Clawket-' + version + '-mac-' + arch + '.zip';
  const archive = join(out, file);
  command('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', app, archive]);
  const updateTo = {
    version, name: 'Clawket ' + version, notes: '', pub_date: new Date().toISOString(),
    url: 'https://github.com/p697/clawket/releases/download/desktop-v' + version + '/' + file,
    sha256: createHash('sha256').update(readFileSync(archive)).digest('hex'), size: statSync(archive).size,
  };
  writeFileSync(join(out, 'clawket-mac-' + arch + '.json'), JSON.stringify({
    currentRelease: version, releases: [{ version, updateTo }],
  }, null, 2) + '\n');
}

try {
  if (existsSync(out)) throw new Error('Move the previous build before packaging again: ' + out);
  const signing = sign && {
    identity: identity(), continueOnError: false, preAutoEntitlements: false,
    optionsForFile: () => ({ hardenedRuntime: true, entitlements: resolve('client-entitlements.plist') }),
  };
  await stageRuntime();
  const [folder] = await packager({
    dir: stage, out, name, platform, arch, electronVersion: devDependencies.electron, appVersion: version,
    appBundleId: 'com.p697.clawket.desktop' + (release ? '' : smoke ? '.check' : '.preview'),
    icon: await appIcon(), asar: false, prune: false, quiet: true,
    ...(!mac && { win32metadata: { CompanyName: 'Clawket contributors' } }),
    ...(sign && { osxSign: signing }), ...(notarize && { osxNotarize: { keychainProfile } }),
  });
  if (!folder) throw new Error('No packaged app');
  const app = join(folder, name + '.app');
  if (mac) {
    if (!sign) command('codesign', ['--force', '--deep', '--sign', '-', app]);
    command('codesign', ['--verify', '--deep', '--strict', app]);
    if (sign) {
      command('codesign', ['-v', '-R=anchor apple generic and certificate 1[field.1.2.840.113635.100.6.2.6] exists and certificate leaf[field.1.2.840.113635.100.6.1.13] exists', app]);
      console.log('Developer ID signature verified.');
    }
  }
  if (smoke) verifyLaunch(mac ? join(app, 'Contents/MacOS', name) : join(folder, name + '.exe'));
  if (notarize) {
    command('xcrun', ['stapler', 'validate', app]);
    command('spctl', ['--assess', '--type', 'execute', app]);
  }
  if (release) publishableFiles(app);
  if (!smoke) console.log(mac ? app : folder);
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 });
}
