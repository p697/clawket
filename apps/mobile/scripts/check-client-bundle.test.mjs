import assert from 'node:assert/strict';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { packageClient } from './build-client.mjs';
import { checkClientBundle, withPhonePage } from './check-client-bundle.mjs';

test('the installed page is local, complete and identical to the phone build', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'phone-bundle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'ios/client');
  withPhonePage((source) => {
    cpSync(source, folder, { recursive: true });
    checkClientBundle(folder, source);
    const corrupt = (name, replace, error) => {
      const target = join(folder, name);
      const old = readFileSync(target, 'utf8');
      writeFileSync(target, replace(old));
      assert.throws(() => checkClientBundle(folder, source), error);
      writeFileSync(target, old);
    };
    corrupt('index.html', (v) => v.replace('Content-Security-Policy', 'oops'), /CSP/);
    corrupt('index.html', (v) => v.replace('<script', '<script type="module"'), /classic/);
    corrupt('index.html', (v) => v.replace('img/icon.png', 'https://invalid.example/icon.png'), /classic/);
    corrupt('ui.css', (v) => v + 'a{color:light-dark(white,black)}', /style/);
    corrupt('ui.js', (v) => v + ' ', /stale/);
    rmSync(join(folder, 'ui.js'));
    assert.throws(() => checkClientBundle(folder, source), /ENOENT/);
  });
  for (const platform of ['ios', 'android']) {
    const env = { EXPO_PUBLIC_CLIENT: '1', CLAWKET_OFFICIAL_BUILD: '1' };
    assert.throws(() => packageClient(platform, env, root), /official/);
    assert.throws(() => packageClient(platform, { EXPO_PUBLIC_CLIENT: 'yes' }, root), /must be/);
    packageClient(platform, { EXPO_PUBLIC_CLIENT: '1' }, root);
    packageClient(platform, { EXPO_PUBLIC_CLIENT: '0' }, root);
    packageClient(platform, {}, root);
    const path = platform === 'ios' ? folder : join(root, 'android/src/main/assets/client');
    assert.deepEqual(readdirSync(path), ['off.txt']);
  }
});
