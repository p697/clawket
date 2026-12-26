import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import { buildConfig, parseBoolean, validateConfig } from './check-public-config.mjs';

const { mergeGeneratedBlock } = createRequire(import.meta.url)('../plugins/with-xcode-env.js');

test('Xcode Release validates after loading local Node with a GUI-style PATH', () => {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-xcode-')));
  try {
    const ios = join(app, 'ios');
    mkdirSync(join(ios, 'Pods'), { recursive: true });
    mkdirSync(join(app, 'scripts'));
    copyFileSync(new URL('./check-public-config.mjs', import.meta.url), join(app, 'scripts/check-public-config.mjs'));
    const generated = mergeGeneratedBlock('export NODE_BINARY=$(command -v node)\n');
    assert.equal(mergeGeneratedBlock(generated), generated);
    writeFileSync(join(ios, '.xcode.env'), generated);
    writeFileSync(join(ios, '.xcode.env.local'), `export NODE_BINARY='${process.execPath.replaceAll("'", "'\\''")}'\n`);
    writeFileSync(join(app, '.env.local'), [
      'EXPO_PUBLIC_POSTHOG_API_KEY=phc_test',
      'EXPO_PUBLIC_POSTHOG_HOST=https://example.test',
      'EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY=appl_test',
      'EXPO_PUBLIC_REVENUECAT_PRO_ENTITLEMENT_ID=pro',
      'EXPO_PUBLIC_SPEECH_URL=wss://speech.clawket.ai/v1/speech',
      'EXPO_PUBLIC_CLIENT=0',
    ].join('\n'));
    // No inherited terminal environment or node on PATH, as in Xcode GUI phases.
    const env = { PATH: '/usr/bin:/bin', PODS_ROOT: join(ios, 'Pods'), CONFIGURATION: 'Release', CLAWKET_OFFICIAL_BUILD: '1' };
    const run = (overrides = {}) => spawnSync('/bin/bash', ['-c', '. "$PODS_ROOT/../.xcode.env"'], {
      cwd: app, env: { ...env, ...overrides }, encoding: 'utf8',
    });
    const valid = run();
    assert.equal(valid.status, 0, valid.stdout + valid.stderr);
    assert.match(valid.stdout, /Public config check \(ios\)/);
    assert.match(valid.stdout, /4\.0 interface: off/);
    const unreleased = run({ EXPO_PUBLIC_CLIENT: '1' });
    assert.equal(unreleased.status, 1);
    assert.match(unreleased.stdout, /Official builds require EXPO_PUBLIC_CLIENT=0/);
    const preview = run({ EXPO_PUBLIC_SPEECH_URL: 'wss://clawket-speech-preview.clawket.workers.dev/v1/speech' });
    assert.equal(preview.status, 1);
    assert.match(preview.stdout, /Store builds require EXPO_PUBLIC_SPEECH_URL/);
    writeFileSync(join(app, '.env.local'), '');
    const community = run({ CLAWKET_OFFICIAL_BUILD: '0' });
    assert.equal(community.status, 0, community.stdout + community.stderr);
    assert.match(community.stdout, /Speech: disabled/);
    assert.equal(run().status, 1, 'Official builds still require integrations');
    writeFileSync(join(ios, '.xcode.env.local'), 'export NODE_BINARY=/missing/node\n');
    const missing = run();
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /Set NODE_BINARY to an executable Node path/);
    assert.equal(run({ CONFIGURATION: 'Debug' }).status, 0);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test('parseBoolean rejects malformed values instead of enabling a release flag', () => {
  assert.equal(parseBoolean('tru'), null);
  assert.equal(parseBoolean({}), null);
});

test('store builds reject malformed boolean flags instead of silently falling back', () => {
  const config = buildConfig({});
  const errors = validateConfig(config, 'android', {
    CLAWKET_REQUIRE_REVENUECAT: 'tru',
  });

  assert.deepEqual(errors, [
    'CLAWKET_REQUIRE_REVENUECAT must be a boolean value (true/false or 1/0).',
  ]);
});

test('Android store builds fail closed when required RevenueCat config is absent', () => {
  const config = buildConfig({});
  const errors = validateConfig(config, 'android', {
    CLAWKET_REQUIRE_REVENUECAT: '1',
  });

  assert.deepEqual(errors, [
    'RevenueCat must be enabled for android store builds, but no EXPO_PUBLIC_REVENUECAT_* configuration was found.',
  ]);
});

test('Android store builds fail closed when required PostHog config is absent', () => {
  const config = buildConfig({});
  const errors = validateConfig(config, 'android', {
    CLAWKET_REQUIRE_POSTHOG: '1',
  });

  assert.deepEqual(errors, [
    'PostHog must be enabled for this build, but no EXPO_PUBLIC_POSTHOG_* configuration was found.',
  ]);
});

test('Android store builds require both the entitlement and Google API key', () => {
  const config = buildConfig({
    EXPO_PUBLIC_REVENUECAT_ENABLED: 'true',
    EXPO_PUBLIC_REVENUECAT_APPLE_API_KEY: 'appl_test',
  });
  const errors = validateConfig(config, 'android', {
    CLAWKET_REQUIRE_REVENUECAT: '1',
  });

  assert.deepEqual(errors, [
    'RevenueCat is enabled but EXPO_PUBLIC_REVENUECAT_PRO_ENTITLEMENT_ID is missing.',
    'RevenueCat is enabled for Android but EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY is missing.',
  ]);
});

test('Android store config passes with the Google API key and entitlement', () => {
  const config = buildConfig({
    EXPO_PUBLIC_POSTHOG_API_KEY: 'phc_test',
    EXPO_PUBLIC_POSTHOG_HOST: 'https://example.test',
    EXPO_PUBLIC_REVENUECAT_GOOGLE_API_KEY: 'goog_test',
    EXPO_PUBLIC_REVENUECAT_PRO_ENTITLEMENT_ID: 'pro',
  });
  const errors = validateConfig(config, 'android', {
    CLAWKET_REQUIRE_POSTHOG: '1',
    CLAWKET_REQUIRE_REVENUECAT: '1',
  });

  assert.deepEqual(errors, []);
});

test('store speech rejects missing and Preview endpoints and accepts the production domain', () => {
  const release = { CLAWKET_REQUIRE_SPEECH: '1' };
  const missing = buildConfig({});
  const preview = buildConfig({ EXPO_PUBLIC_SPEECH_URL: 'wss://clawket-speech-preview.clawket.workers.dev/v1/speech' });
  const production = buildConfig({ EXPO_PUBLIC_SPEECH_URL: 'wss://speech.clawket.ai/v1/speech' });
  const expected = ['Store builds require EXPO_PUBLIC_SPEECH_URL=wss://speech.clawket.ai/v1/speech.'];

  assert.deepEqual(validateConfig(missing, 'android', release), expected);
  assert.deepEqual(validateConfig(preview, 'ios', release), expected);
  assert.deepEqual(validateConfig(production, 'android', release), []);
});

test('EAS store profiles provide the production speech endpoint', () => {
  const eas = JSON.parse(readFileSync(new URL('../eas.json', import.meta.url), 'utf8'));
  const production = eas.build.production;

  assert.equal(production.environment, 'production');
  assert.equal(production.env.CLAWKET_OFFICIAL_BUILD, '1');
  assert.equal(production.env.CLAWKET_REQUIRE_SPEECH, '1');
  assert.equal(production.env.EXPO_PUBLIC_SPEECH_URL, 'wss://speech.clawket.ai/v1/speech');
  assert.equal(production.env.EXPO_PUBLIC_CLIENT, '0');
  assert.equal(eas.build.testflight.extends, 'production');
  assert.match(validateConfig(buildConfig(production.env), 'android', production.env).join('\n'), /RevenueCat must be enabled/);
  assert.equal(eas.build.community.env.CLAWKET_OFFICIAL_BUILD, '0');
  assert.deepEqual(validateConfig(buildConfig({}), 'android', eas.build.community.env), []);
});

test('the 4.0 interface stays out of official builds and accepts no value but 0 and 1', () => {
  const check = (env) => validateConfig(buildConfig(env), 'android', env).filter((error) => error.includes('EXPO_PUBLIC_CLIENT'));
  const official = (value) => check({ CLAWKET_OFFICIAL_BUILD: '1', ...(value === undefined ? {} : { EXPO_PUBLIC_CLIENT: value }) });

  assert.deepEqual(official('0'), []);
  for (const value of [undefined, '', '1']) {
    assert.deepEqual(official(value), ['Official builds require EXPO_PUBLIC_CLIENT=0 (environment or .env.local): the 4.0 interface is not released yet.']);
  }
  for (const env of [{}, { EXPO_PUBLIC_CLIENT: '0' }, { EXPO_PUBLIC_CLIENT: '1' }]) assert.deepEqual(check(env), []);
  for (const value of ['true', 'yes', 'on', '2', '01', ' 1', '1 ', '"1"']) {
    for (const errors of [official(value), check({ EXPO_PUBLIC_CLIENT: value })]) {
      assert.deepEqual(errors, ['EXPO_PUBLIC_CLIENT must be exactly 0 or 1.'], JSON.stringify(value));
    }
  }
});

test('the check reads the .env files a release bundle reads, as Expo reads them', () => {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-env-')));
  // The loader the installed Expo CLI bundles with, so an Expo upgrade that reads files differently fails here.
  const expo = createRequire(createRequire(import.meta.url).resolve('expo/package.json'));
  const { parseProjectEnv } = createRequire(expo.resolve('@expo/cli/package.json'))('@expo/env');
  try {
    mkdirSync(join(app, 'scripts'));
    const script = join(app, 'scripts/check-public-config.mjs');
    copyFileSync(new URL('./check-public-config.mjs', import.meta.url), script);
    const client = (env = {}) => JSON.parse(spawnSync(process.execPath, [script, '--json', '--platform=android'], {
      env: { PATH: process.env.PATH, ...env }, encoding: 'utf8',
    }).stdout).config.client;
    const bundled = () => parseProjectEnv(app, { mode: 'production', silent: true, systemEnv: {} }).env.EXPO_PUBLIC_CLIENT;

    assert.equal(client(), '');
    // Lowest priority first, so every step proves that the new file wins over the ones before it.
    const steps = [['.env', '0'], ['.env.production', '1'], ['.env.local', '0'], ['.env.production.local', '1']];
    for (const [name, value] of steps) {
      writeFileSync(join(app, name), `EXPO_PUBLIC_CLIENT=${value}\n`);
      assert.deepEqual([client(), bundled()], [value, value], name);
    }
    assert.equal(client({ EXPO_PUBLIC_CLIENT: '0' }), '0', 'the environment wins over every file');

    const lines = [
      ['EXPO_PUBLIC_CLIENT=0\nEXPO_PUBLIC_CLIENT=1\n', '1'],
      ['EXPO_PUBLIC_CLIENT=0\nexport EXPO_PUBLIC_CLIENT=1\n', '1'],
      ['export EXPO_PUBLIC_CLIENT=1\r\nEXPO_PUBLIC_CLIENT=0\r\n', '0'],
      ['EXPO_PUBLIC_CLIENT="1"\n', '1'],
      ["EXPO_PUBLIC_CLIENT = '0'\n", '0'],
      ['EXPO_PUBLIC_CLIENT=0 # off\n', '0'],
      ['EXPO_PUBLIC_CLIENT="0 "\n', '0 '],
      ['\uFEFFEXPO_PUBLIC_CLIENT=1\n', '1'],
      ['# EXPO_PUBLIC_CLIENT=0\nEXPO_PUBLIC_CLIENT=1', '1'],
    ];
    for (const [content, value] of lines) {
      writeFileSync(join(app, '.env.production.local'), content);
      assert.deepEqual([client(), bundled()], [value, value], JSON.stringify(content));
    }
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test('a local 4.0 test value is never synced to EAS store environments', () => {
  const app = realpathSync(mkdtempSync(join(tmpdir(), 'clawket-sync-')));
  try {
    for (const name of ['scripts', 'bin']) mkdirSync(join(app, name));
    copyFileSync(new URL('./sync-eas-env-from-local.mjs', import.meta.url), join(app, 'scripts/sync.mjs'));
    writeFileSync(join(app, '.env.local'), 'EXPO_PUBLIC_CLIENT=1\nEXPO_PUBLIC_DOCS_URL=https://example.test\n');
    writeFileSync(join(app, 'bin/npx'), '#!/bin/sh\n', { mode: 0o755 });
    const sync = spawnSync(process.execPath, [join(app, 'scripts/sync.mjs')], { env: { PATH: join(app, 'bin') }, encoding: 'utf8' });

    assert.equal(sync.status, 0, sync.stderr);
    assert.match(sync.stdout, /^Syncing EXPO_PUBLIC_DOCS_URL -> production, preview, development$/m);
    assert.match(sync.stdout, /^Syncing EXPO_PUBLIC_CLIENT -> development$/m);
  } finally {
    rmSync(app, { recursive: true, force: true });
  }
});

test('the isolated demo requires both test switches and a non-official build', () => {
  const check = (env) => validateConfig(buildConfig(env), 'android', env).filter(e => e.includes('CLIENT_DEMO'));
  const demo = { EXPO_PUBLIC_CLIENT: '1', EXPO_PUBLIC_CLIENT_DEMO: '1' };
  assert.deepEqual(check(demo), []);
  assert.equal(check({ EXPO_PUBLIC_CLIENT_DEMO: '1' }).length, 1);
  assert.equal(check({ ...demo, CLAWKET_OFFICIAL_BUILD: '1' }).length, 1);
  assert.equal(check({ ...demo, EXPO_PUBLIC_CLIENT_DEMO: 'yes' }).length, 1);
});
