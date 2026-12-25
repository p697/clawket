import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/** The given paths that the committed ignore files cover, matching case as CI does; the files need not exist. */
function ignored(paths) {
  const result = spawnSync('git', ['-c', 'core.excludesFile=', '-c', 'core.ignoreCase=false', 'check-ignore', '--no-index', '--stdin'], {
    cwd: REPOSITORY_ROOT, input: paths.join('\n'), encoding: 'utf8',
  });
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  return result.stdout.split('\n').filter(Boolean);
}

// The history scan covers every commit, so a key committed once stays public and has to be replaced.
test('signing files, server keys and local Worker configuration cannot be committed', () => {
  const secrets = [
    'apps/mobile/google-services.json',
    'apps/mobile/android/app/google-services.json',
    'apps/mobile/GoogleService-Info.plist',
    'apps/link-worker/fcm-service-account.json',
    'play_service_account.json',
    'apps/link-worker/serviceAccount.json',
    'apps/link-worker/serviceAccountKey.json',
    'ServiceAccount-preview.json',
    'clawket-firebase-adminsdk-a1b2c-0123456789.json',
    'apps/link-worker/AuthKey_ABCDE12345.p8',
    'apps/link-worker/.dev.vars',
    'apps/link-worker/.dev.vars.preview',
    'apps/link-worker/wrangler.local.toml',
    'apps/link-worker/wrangler.preview.local.toml',
    'apps/link-worker/wrangler.production.local.jsonc',
  ];
  assert.deepEqual(ignored(secrets), secrets);
});

test('the client page built into the phone app is ignored on both platforms', () => {
  const built = [
    'apps/mobile/modules/clawket-client/ios/client/index.html',
    'apps/mobile/modules/clawket-client/android/src/main/assets/client/ui.js',
  ];
  assert.deepEqual(ignored(built), built);
});

test('examples and the source beside generated files stay in the repository', () => {
  assert.deepEqual(ignored([
    'apps/link-worker/wrangler.example.toml',
    'apps/link-worker/wrangler.preview.example.toml',
    'apps/link-worker/src/index.ts',
    'apps/mobile/modules/clawket-client/ios/ClawketClient.podspec',
    'apps/mobile/modules/clawket-client/android/src/main/AndroidManifest.xml',
    'packages/ui/src/index.html',
  ]), []);
});
