import { cpSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildConfig, parseBoolean } from './check-public-config.mjs';
import { checkClientBundle, withPhonePage } from './check-client-bundle.mjs';

const MODULE = join(import.meta.dirname, '../modules/clawket-client');

export function packageClient(platform, env, root = MODULE) {
  if (platform !== 'ios' && platform !== 'android') throw new Error('Expected ios or android');
  const folder = join(root, platform, platform === 'ios' ? 'client' : 'src/main/assets/client');
  const { client } = buildConfig(env);
  if (!['', '0', '1'].includes(client)) throw new Error('EXPO_PUBLIC_CLIENT must be 0 or 1');
  if (client === '1' && parseBoolean(env.CLAWKET_OFFICIAL_BUILD)) {
    throw new Error('The 4.0 interface cannot ship in official builds yet');
  }
  // Never carry files from a previous QA build into a subsequent store build.
  if (client !== '1') {
    rmSync(folder, { force: true, recursive: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'off.txt'), 'The 4.0 client is off.\n');
    console.log('Clawket phone page off for ' + platform);
    return;
  }
  withPhonePage((source) => {
    rmSync(folder, { force: true, recursive: true });
    cpSync(source, folder, { recursive: true });
    checkClientBundle(folder, source);
  });
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  packageClient(process.argv[2], process.env);
}
