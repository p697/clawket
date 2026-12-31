import homeWidgets from '../plugins/with-home-widgets.js';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import appConfig from '../app.config.js';
import {
  validateAppConfig,
  validateAppConfigSource,
  validateAndroidMediaPermissions,
  validateAndroidReleaseShrinking,
  ANDROID_REQUIRED_KEEP_RULES,
} from './check-app-config.mjs';

test('source config has no operator account and supports explicitly supplied build identities', () => {
  const source = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  assert.equal(source.expo.ios.appleTeamId, undefined);
  assert.equal(source.expo.owner, undefined);
  assert.equal(source.expo.extra.eas.projectId, undefined);
  const names = ['EXPO_APPLE_TEAM_ID', 'EXPO_EAS_OWNER', 'EXPO_EAS_PROJECT_ID'];
  const previous = names.map(name => process.env[name]);
  try {
    for (const name of names) delete process.env[name];
    const community = appConfig({ config: source.expo });
    assert.equal(community.ios.appleTeamId, undefined);
    assert.equal(community.extra.eas.projectId, undefined);
    process.env.EXPO_APPLE_TEAM_ID = 'TESTTEAM00';
    process.env.EXPO_EAS_OWNER = 'test-owner';
    process.env.EXPO_EAS_PROJECT_ID = 'test-project';
    const own = appConfig({ config: source.expo });
    assert.equal(own.ios.appleTeamId, 'TESTTEAM00');
    assert.equal(own.owner, 'test-owner');
    assert.equal(own.extra.eas.projectId, 'test-project');
    assert.deepEqual(own.extra.eas.build, source.expo.extra.eas.build);
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
});

test('accepts an iOS app config with tablet support enabled', () => {
  assert.deepEqual(validateAppConfig(JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'))), []);
});

test('rejects missing scene support and ordering that would restore the launch crash', () => {
  const expo = { ios: { supportsTablet: true }, plugins: [] };
  assert.match(validateAppConfig({ expo })[0], /enableSceneSupport/);
  expo.plugins = [['expo-build-properties', { ios: { enableSceneSupport: true } }], './plugins/with-paste-input-setup'];
  assert.match(validateAppConfig({ expo })[0], /must follow/);
});

test('rejects a config that makes the adaptive iPad UI unreachable', () => {
  assert.deepEqual(validateAppConfig({
    expo: {
      ios: { supportsTablet: false },
    },
  }), [
    'expo.ios.supportsTablet must be true so the canonical iPad sheet presentation is reachable.',
  ]);
});

test('fails closed on missing and corrupted config input', () => {
  assert.deepEqual(validateAppConfig({}), [
    'app.json must contain an expo object.',
  ]);
  assert.deepEqual(validateAppConfigSource(''), [
    'app.json must not be empty.',
  ]);
  assert.deepEqual(validateAppConfigSource('{"expo":'), [
    'app.json must contain valid JSON.',
  ]);
});


test('rejects portrait-only or fullscreen-only iPad config', () => {
  const source = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  source.expo.ios.requireFullScreen = true;
  assert.match(validateAppConfig(source)[0], /resizable windows/);
  source.expo.ios.requireFullScreen = false;
  source.expo.ios.infoPlist['UISupportedInterfaceOrientations~ipad'] = ['UIInterfaceOrientationPortrait'];
  assert.match(validateAppConfig(source)[0], /all four orientations/);
});


test('widget resources recover the invalid Xcode group path without changing a real resource directory', () => {
  for (const path of [undefined, 'undefined']) {
    const group = { path, name: 'Resources', children: [{ value: 'widget-mark' }] };
    const project = { pbxGroupByName: () => group };
    homeWidgets.normalizeWidgetResources(project);
    homeWidgets.normalizeWidgetResources(project);
    assert.equal(Object.hasOwn(group, 'path'), false);
    assert.deepEqual(group.children, [{ value: 'widget-mark' }]);
  }
  const existing = { path: 'Assets', children: [] };
  homeWidgets.normalizeWidgetResources({ pbxGroupByName: () => existing });
  assert.equal(existing.path, 'Assets');
});

test('rejects restored media reads, missing blocks and default media-library permissions', () => {
  const source = () => JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  for (const permission of source().expo.android.blockedPermissions) {
    const requested = source();
    requested.expo.android.permissions.push(permission);
    assert.match(validateAppConfig(requested)[0], /must be blocked/);
    const unblocked = source();
    unblocked.expo.android.blockedPermissions = unblocked.expo.android.blockedPermissions.filter(value => value !== permission);
    assert.match(validateAppConfig(unblocked)[0], /must be blocked/);
  }
  for (const granularPermissions of [undefined, ['photo'], ['video'], ['audio'], '']) {
    const config = source();
    config.expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-media-library')[1].granularPermissions = granularPermissions;
    assert.match(validateAppConfig(config)[0], /granularPermissions/);
  }
  for (const field of ['permissions', 'blockedPermissions']) {
    const malformed = source();
    malformed.expo.android[field].push(null);
    assert.match(validateAppConfig(malformed)[0], /must be blocked/);
  }
});

test('media permission validation fails closed on missing or malformed inputs', () => {
  for (const expo of [undefined, {}, { android: [] }, { android: {} }, { android: { permissions: [], blockedPermissions: '' } }]) {
    assert.equal(validateAndroidMediaPermissions(expo).length, 1);
  }
});

test('rejects release configs that turn off R8, enable resource shrinking or drop keep rules', () => {
  const source = () => JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const androidOf = config => config.expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-build-properties')[1].android;
  assert.deepEqual(validateAndroidReleaseShrinking(source().expo), []);
  for (const value of [false, undefined, 'true']) {
    const config = source();
    androidOf(config).enableMinifyInReleaseBuilds = value;
    assert.match(validateAppConfig(config)[0], /enableMinifyInReleaseBuilds/);
  }
  for (const value of [true, undefined]) {
    const config = source();
    androidOf(config).enableShrinkResourcesInReleaseBuilds = value;
    assert.match(validateAppConfig(config)[0], /enableShrinkResourcesInReleaseBuilds/);
  }
  for (const rule of ANDROID_REQUIRED_KEEP_RULES) {
    const config = source();
    androidOf(config).extraProguardRules = androidOf(config).extraProguardRules.replace(rule, '');
    assert.match(validateAppConfig(config)[0], /missing required keep rules/);
  }
  for (const rules of [undefined, '', 42]) {
    const config = source();
    androidOf(config).extraProguardRules = rules;
    assert.match(validateAppConfig(config)[0], /missing required keep rules/);
  }
});

test('release shrinking validation fails closed on missing or malformed inputs', () => {
  const plugin = android => ({ plugins: [['expo-build-properties', { android }]] });
  for (const expo of [undefined, {}, { plugins: 'x' }, { plugins: [['expo-build-properties']] }, plugin([]), plugin(null),
    { plugins: [['expo-build-properties', { android: { enableMinifyInReleaseBuilds: true } }], ['expo-build-properties', {}]] }]) {
    assert.equal(validateAndroidReleaseShrinking(expo).length, 1);
  }
});

test('the local iOS QA identity cannot replace the store app or share its group or links', () => {
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const env = ['CLAWKET_IOS_QA', 'CLAWKET_ANDROID_QA', 'CLAWKET_OFFICIAL_BUILD'];
  const before = env.map((name) => process.env[name]);
  try {
    delete process.env.CLAWKET_ANDROID_QA;
    process.env.CLAWKET_IOS_QA = '1';
    delete process.env.CLAWKET_OFFICIAL_BUILD;
    assert.throws(() => appConfig({ config: expo }), /non-official/);
    process.env.CLAWKET_OFFICIAL_BUILD = '1';
    assert.throws(() => appConfig({ config: expo }), /non-official/);
    process.env.CLAWKET_OFFICIAL_BUILD = '0';
    const qa = appConfig({ config: expo });
    assert.equal(qa.ios.bundleIdentifier, 'com.p697.clawket.qa');
    assert.equal(qa.scheme, 'clawket-qa');
    assert.deepEqual(qa.ios.associatedDomains, []);
    const [share] = qa.extra.eas.build.experimental.ios.appExtensions;
    assert.equal(share.bundleIdentifier, 'com.p697.clawket.qa.expo-sharing-extension');
    assert.deepEqual(share.entitlements['com.apple.security.application-groups'], ['group.com.p697.clawket.qa']);
    delete process.env.CLAWKET_IOS_QA;
    const store = appConfig({ config: expo });
    assert.equal(store.ios.bundleIdentifier, 'com.p697.clawket');
    assert.equal(store.scheme, 'clawket');
    assert.equal(store.extra.eas.build.experimental.ios.appExtensions[0].bundleIdentifier, 'com.p697.clawket.expo-sharing-extension');
  } finally {
    env.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
  }
});

test('Android demo builds leave verified links and the original scheme to the installed store app', () => {
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const env = ['CLAWKET_IOS_QA', 'CLAWKET_ANDROID_QA', 'CLAWKET_OFFICIAL_BUILD', 'EXPO_PUBLIC_CLIENT_DEMO'];
  const before = env.map(name => process.env[name]);
  try {
    delete process.env.CLAWKET_IOS_QA;
    process.env.CLAWKET_ANDROID_QA = '1';
    process.env.EXPO_PUBLIC_CLIENT_DEMO = '1';
    delete process.env.CLAWKET_OFFICIAL_BUILD;
    assert.throws(() => appConfig({ config: expo }), /non-official/);
    process.env.CLAWKET_OFFICIAL_BUILD = '1';
    assert.throws(() => appConfig({ config: expo }), /non-official/);
    process.env.CLAWKET_OFFICIAL_BUILD = '0';
    const qa = appConfig({ config: expo });
    assert.equal(qa.scheme, 'clawket-qa');
    assert.deepEqual(qa.android.intentFilters, []);
    assert.equal(qa.android.package, 'com.p697.clawket');
    delete process.env.CLAWKET_ANDROID_QA;
    const store = appConfig({ config: expo });
    assert.equal(store.scheme, 'clawket');
    assert.ok(store.android.intentFilters.some(filter => filter.autoVerify));
  } finally {
    env.forEach((name, i) => {
      if (before[i] === undefined) delete process.env[name];
      else process.env[name] = before[i];
    });
  }
});

test('the launch screen stands on the color of the home page in both appearances', async () => {
  const { existsSync } = await import('node:fs');
  const { expo } = JSON.parse(readFileSync(new URL('../app.json', import.meta.url), 'utf8'));
  const splash = expo.plugins.find(plugin => Array.isArray(plugin) && plugin[0] === 'expo-splash-screen')?.[1];
  const colors = readFileSync(new URL('../src/theme/theme.test.ts', import.meta.url), 'utf8');
  const pages = [...colors.matchAll(/canvasGrouped: '(#[0-9A-Fa-f]{6})'/g)].map(match => match[1]);
  assert.equal(pages.length, 2);
  assert.deepEqual([splash?.backgroundColor, splash?.dark?.backgroundColor], pages);
  for (const image of [splash.image, splash.dark.image]) assert.ok(existsSync(new URL(`../${image}`, import.meta.url)), image);
});
