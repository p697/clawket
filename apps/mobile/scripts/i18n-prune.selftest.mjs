import assert from 'node:assert/strict';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  SUPPORTED_LOCALES,
  loadLocaleCatalogs,
  parseArguments,
  parseLocaleCatalog,
  runI18nPrune,
  validateAppConfig,
  validateCatalogs,
} from './i18n-prune.mjs';

const fixtureCatalogs = {
  common: {
    'Used common': 'Used common',
    'Dynamic common': 'Dynamic common',
    'Dead common': 'Dead common',
  },
  chat: {
    'Used chat': 'Used chat',
    'Shared chat': 'Shared chat',
    thinking_high: 'High',
    'Dead chat': 'Dead chat',
  },
  config: {
    'Used config': 'Used config',
    'Retain config': 'Retain config',
    'Dead config': 'Dead config',
  },
  settings: {
    'Used settings': 'Used settings',
    'Dead settings': 'Dead settings',
  },
};

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function localizedCatalogs(locale) {
  if (locale === 'en') return clone(fixtureCatalogs);
  return Object.fromEntries(Object.entries(fixtureCatalogs).map(([namespace, catalog]) => [
    namespace,
    Object.fromEntries(Object.entries(catalog).map(([key, value]) => [key, `${locale} ${value}`])),
  ]));
}

function makeCatalogMatrix(overrides = {}) {
  return Object.fromEntries(SUPPORTED_LOCALES.map((locale) => [
    locale,
    clone(overrides[locale] ?? localizedCatalogs(locale)),
  ]));
}

function makeAppConfig(overrides = {}) {
  const locales = overrides.locales ?? SUPPORTED_LOCALES;
  return JSON.stringify({
    expo: {
      ios: { infoPlist: { CFBundleLocalizations: overrides.bundle ?? locales } },
      plugins: [
        'expo-font',
        './plugins/with-locales',
        ['expo-localization', { ...overrides.rtl, supportedLocales: locales }],
      ],
    },
  });
}

/** A repository with a phone workspace, whose folder is returned, and the shared package it words lines for. */
function createFixture(context) {
  const repository = mkdtempSync(join(tmpdir(), 'clawket-i18n-prune-selftest-'));
  context.after(() => rmSync(repository, { recursive: true, force: true }));
  const root = join(repository, 'apps', 'mobile');
  const shared = join(repository, 'packages', 'inbox', 'src');
  mkdirSync(shared, { recursive: true });
  writeFileSync(join(shared, 'shared.ts'), "export const line = (t) => t('Shared chat', { ns: 'chat' });\n", 'utf8');
  const localeRoot = join(root, 'src', 'i18n', 'locales');
  for (const locale of SUPPORTED_LOCALES) {
    const directory = join(localeRoot, locale);
    mkdirSync(directory, { recursive: true });
    for (const [namespace, catalog] of Object.entries(localizedCatalogs(locale))) {
      writeFileSync(
        join(directory, `${namespace}.json`),
        `${JSON.stringify(catalog, null, 2)}\n`,
        'utf8',
      );
    }
  }
  writeFileSync(join(root, 'app.json'), makeAppConfig(), 'utf8');
  writeFileSync(
    join(root, 'src', 'Example.tsx'),
    `import { Trans, useTranslation } from 'react-i18next';
import i18n from './i18n';

export function Example({ runtimeKey, level }) {
  const { t } = useTranslation('common');
  t('Used common');
  t(runtimeKey);
  t(\`thinking_\${level}\`, { ns: 'chat' });
  i18n.t('Used chat', { ns: 'chat' });
  i18n.t('Used settings', { ns: 'settings' });
  return <Trans ns="config" i18nKey="Used config" />;
}
`,
    'utf8',
  );
  writeFileSync(
    join(root, 'src', 'Scoped.tsx'),
    `import { useTranslation } from 'react-i18next';

export function First() {
  const { t } = useTranslation(['chat', 'config']);
  return t('Used config');
}

export function Second() {
  const { t } = useTranslation('settings');
  return t('Used settings') + t('Used chat');
}
`,
    'utf8',
  );
  writeFileSync(
    join(root, 'src', 'Origin.ts'),
    `export const RUNTIME_KEYS = ['Dynamic common'] as const;
`,
    'utf8',
  );
  writeFileSync(
    join(root, 'App.tsx'),
    `import i18n from './src/i18n';

export function App() {
  return i18n.t('Dead config', { ns: 'config' });
}
`,
    'utf8',
  );
  return root;
}

const fixtureOrigins = [
  { file: 'src/Example.tsx', argument: 'runtimeKey', origin: 'src/Origin.ts' },
];

function snapshotLocales(root) {
  const values = {};
  for (const locale of SUPPORTED_LOCALES) {
    for (const namespace of Object.keys(fixtureCatalogs)) {
      const path = join(root, 'src', 'i18n', 'locales', locale, `${namespace}.json`);
      values[`${locale}/${namespace}`] = readFileSync(path, 'utf8');
    }
  }
  return values;
}

test('validates the supported-locale, four-namespace catalog matrix', () => {
  const result = validateCatalogs(makeCatalogMatrix());
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.namespaces, ['chat', 'common', 'config', 'settings']);
  assert.equal(result.catalogKeyCount, 12);
  assert.equal(SUPPORTED_LOCALES.length, 19);
  assert.equal(SUPPORTED_LOCALES[0], 'en');

  const legacyConsoleLayout = makeCatalogMatrix();
  for (const locale of SUPPORTED_LOCALES) {
    legacyConsoleLayout[locale].console = legacyConsoleLayout[locale].settings;
    delete legacyConsoleLayout[locale].settings;
  }
  assert.ok(
    validateCatalogs(legacyConsoleLayout).errors.some(
      (error) => error.includes('expected exactly one supported four-namespace layout'),
    ),
  );
});

test('fails closed for corrupted, empty, duplicate, missing, and inconsistent inputs', () => {
  assert.throws(() => parseLocaleCatalog('', 'empty.json'), /missing or empty/u);
  assert.throws(() => parseLocaleCatalog('{bad', 'bad.json'), /malformed JSON/u);
  assert.throws(
    () => parseLocaleCatalog('{"Same":"one","Same":"two"}', 'duplicate.json'),
    /duplicate key/u,
  );

  const missingLocale = makeCatalogMatrix();
  delete missingLocale.es;
  assert.ok(validateCatalogs(missingLocale).errors.some((error) => error.includes('missing locales')));

  const inconsistent = makeCatalogMatrix();
  delete inconsistent.ja.chat['Dead chat'];
  assert.ok(
    validateCatalogs(inconsistent).errors.some(
      (error) => error.includes('ja/chat: missing keys: Dead chat'),
    ),
  );

  const empty = makeCatalogMatrix();
  empty.ko.config = {};
  assert.ok(
    validateCatalogs(empty).errors.some(
      (error) => error.includes('ko/config: catalog is missing, empty, or malformed'),
    ),
  );

  const untranslated = makeCatalogMatrix({ ar: clone(fixtureCatalogs) });
  assert.ok(
    validateCatalogs(untranslated).errors.some(
      (error) => error.includes('ar/chat: 100% of values equal English; catalog looks untranslated'),
    ),
  );

  const tokens = makeCatalogMatrix();
  tokens.en.common['Hello {{name}}'] = 'Hello {{name}}';
  for (const locale of SUPPORTED_LOCALES) {
    if (locale !== 'en') tokens[locale].common['Hello {{name}}'] = `${locale} {{ name }}`;
  }
  tokens.de.common['Hello {{name}}'] = 'Hallo {{nom}}';
  const tokenErrors = validateCatalogs(tokens).errors;
  assert.deepEqual(tokenErrors, [
    'de/common: interpolation tokens differ for "Hello {{name}}" (expected name, found nom)',
  ]);

  assert.deepEqual(validateAppConfig(makeAppConfig()), []);
  assert.match(validateAppConfig('{oops')[0], /malformed JSON/u);
  assert.deepEqual(validateAppConfig(makeAppConfig({ bundle: ['en'] })), [
    `app.json: expo.ios.infoPlist.CFBundleLocalizations must list exactly ${SUPPORTED_LOCALES.join(', ')}`,
  ]);
  assert.deepEqual(validateAppConfig(makeAppConfig({ rtl: { supportsRTL: true } })), [
    'app.json: omit static supportsRTL/forcesRTL; AppLanguageProvider owns runtime direction',
  ]);
  assert.deepEqual(validateAppConfig(makeAppConfig({ locales: ['en'] })).length, 2);
});

test('fails closed when app.json is missing or registers a different locale set', (context) => {
  const root = createFixture(context);
  const output = [];
  writeFileSync(join(root, 'app.json'), makeAppConfig({ locales: SUPPORTED_LOCALES.slice(1) }), 'utf8');
  assert.equal(runI18nPrune({ root, mode: 'catalog', log: () => {}, error: (line) => output.push(line) }).exitCode, 1);
  assert.match(output.join('\n'), /CFBundleLocalizations must list exactly/u);
  rmSync(join(root, 'app.json'));
  assert.equal(runI18nPrune({ root, mode: 'catalog', log: () => {}, error: (line) => output.push(line) }).exitCode, 1);
  assert.match(output.join('\n'), /cannot read .*app\.json/u);
});

test('reports deterministically without writing and protects dynamic and retained keys', (context) => {
  const root = createFixture(context);
  const before = snapshotLocales(root);
  const output = [];
  const result = runI18nPrune({
    root,
    mode: 'report',
    retainRules: { exact: { config: ['Retain config'] }, prefixes: {} },
    dynamicOrigins: [],
    log: (line) => output.push(line),
    error: (line) => output.push(line),
  });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(snapshotLocales(root), before);
  assert.deepEqual(result.report.analysis.removable, [
    'chat:Dead chat',
    'settings:Dead settings',
  ]);
  // Bindings resolve lexically: the second component's `t` only sees `settings`.
  assert.deepEqual(result.report.analysis.missingReferences, [
    'settings:Used chat @ src/Scoped.tsx:10:31',
  ]);
  assert.deepEqual(result.report.analysis.retained, [
    'chat:thinking_high',
    'config:Retain config',
  ]);
  assert.deepEqual(result.report.analysis.dynamicProtected, ['common:Dead common']);
  assert.deepEqual(result.report.analysis.protectedNamespaces, ['common']);
  assert.match(output[0], /files=5 locales=19 namespaces=4 catalog_keys=12/u);
  assert.ok(output.some((line) => line === 'UNUSED remove chat:Dead chat'));
});

test('fails closed without the shared package whose lines the phone words', (context) => {
  const root = createFixture(context);
  const output = [];
  const run = () => runI18nPrune({ root, dynamicOrigins: [], log: () => {}, error: (line) => output.push(line) }).exitCode;
  assert.equal(run(), 0);
  rmSync(join(root, '..', '..', 'packages', 'inbox', 'src', 'shared.ts'));
  assert.equal(run(), 1, 'an empty folder');
  rmSync(join(root, '..', '..', 'packages'), { recursive: true });
  assert.equal(run(), 1, 'a missing folder');
  assert.equal(output.filter((line) => /no TypeScript source files found under .*inbox/u.test(line)).length, 2);
});

test('strict fails on actionable debt and explicit write removes only proven-unused keys', (context) => {
  const root = createFixture(context);
  const retainRules = { exact: { config: ['Retain config'] }, prefixes: {} };
  const strict = runI18nPrune({
    root,
    mode: 'strict',
    retainRules,
    dynamicOrigins: [],
    log: () => {},
    error: () => {},
  });
  assert.equal(strict.exitCode, 1);

  const blocked = runI18nPrune({
    root,
    mode: 'write',
    retainRules,
    dynamicOrigins: [],
    log: () => {},
    error: () => {},
  });
  assert.equal(blocked.exitCode, 1, 'a missing reference must block writing');

  rmSync(join(root, 'src', 'Scoped.tsx'));
  const write = runI18nPrune({
    root,
    mode: 'write',
    retainRules,
    dynamicOrigins: [],
    log: () => {},
    error: () => {},
  });
  assert.equal(write.exitCode, 0);
  assert.deepEqual(write.writeResult, { filesWritten: SUPPORTED_LOCALES.length * 2, keysRemoved: 2 });

  const loaded = loadLocaleCatalogs(root);
  assert.deepEqual(loaded.errors, []);
  for (const locale of SUPPORTED_LOCALES) {
    assert.ok('Dead common' in loaded.catalogs[locale].common);
    assert.ok('Dynamic common' in loaded.catalogs[locale].common);
    assert.ok('thinking_high' in loaded.catalogs[locale].chat);
    assert.ok('Retain config' in loaded.catalogs[locale].config);
    assert.ok(!('Dead chat' in loaded.catalogs[locale].chat));
    assert.ok('Dead config' in loaded.catalogs[locale].config);
    assert.ok(!('Dead settings' in loaded.catalogs[locale].settings));
  }
});

test('registered dynamic origins unprotect their namespace and stale entries fail closed', (context) => {
  const root = createFixture(context);
  rmSync(join(root, 'src', 'Scoped.tsx'));
  const retainRules = { exact: { config: ['Retain config'] }, prefixes: {} };

  const registered = runI18nPrune({
    root,
    mode: 'report',
    retainRules,
    dynamicOrigins: fixtureOrigins,
    log: () => {},
    error: () => {},
  });
  assert.equal(registered.exitCode, 0);
  assert.deepEqual(registered.report.analysis.registryErrors, []);
  assert.deepEqual(registered.report.analysis.protectedNamespaces, []);
  assert.deepEqual(registered.report.analysis.dynamicProtected, []);
  assert.deepEqual(registered.report.analysis.removable, [
    'chat:Dead chat',
    'common:Dead common',
    'settings:Dead settings',
  ]);
  assert.ok(registered.report.analysis.dynamicCalls.some((call) => call.endsWith('origin=src/Origin.ts')));

  const stale = runI18nPrune({
    root,
    mode: 'write',
    retainRules,
    dynamicOrigins: [
      { file: 'src/Example.tsx', argument: 'movedKey', origin: 'src/Origin.ts' },
      { file: 'src/Example.tsx', argument: 'runtimeKey', origin: 'src/Missing.ts' },
    ],
    log: () => {},
    error: () => {},
  });
  assert.equal(stale.exitCode, 1);
  assert.deepEqual(stale.report.analysis.registryErrors, [
    'src/Example.tsx t(movedKey): no matching dynamic call was found',
    'src/Example.tsx t(runtimeKey): origin src/Missing.ts was not scanned',
  ]);
  assert.equal(stale.writeResult, undefined);
});

test('rejects unsafe CLI combinations and parses explicit retention rules', () => {
  assert.throws(() => parseArguments(['--strict', '--write']), /choose only one/u);
  assert.throws(() => parseArguments(['--catalog-only', '--write']), /choose only one/u);
  assert.throws(() => parseArguments(['--unknown']), /unknown argument/u);
  assert.throws(() => parseArguments(['--retain=missing-separator']), /namespace:value/u);
  const parsed = parseArguments([
    '--strict',
    '--retain=config:Runtime label',
    '--retain-prefix=chat:thinking_',
  ]);
  assert.equal(parsed.mode, 'strict');
  assert.deepEqual(parsed.retainRules, {
    exact: { config: ['Runtime label'] },
    prefixes: { chat: ['thinking_'] },
  });

  assert.equal(parseArguments(['--catalog-only']).mode, 'catalog');
});


test('native locale migration removes stale static RTL flags without disabling RTL support', async () => {
  const { default: plugin } = await import('../plugins/with-locales.js');
  const config = plugin({ name: 'Clawket', slug: 'clawket' });
  const apply = async (platform, mod, modResults) => (await config.mods[platform][mod]({ ...config, modRequest: {}, modResults })).modResults;
  const plist = { CFBundleLocalizations: ['en', 'ar'], ExpoLocalization_supportsRTL: true, ExpoLocalization_forcesRTL: false, Other: 'keep' };
  assert.deepEqual(await apply('ios', 'infoPlist', plist), { CFBundleLocalizations: ['en', 'ar'], Other: 'keep' });
  assert.deepEqual(await apply('ios', 'infoPlist', plist), plist);
  const strings = { resources: { string: [
    { $: { name: 'app_name' }, _: 'Clawket' },
    { $: { name: 'ExpoLocalization_supportsRTL' }, _: 'true' },
    { $: { name: 'ExpoLocalization_forcesRTL' }, _: 'false' },
  ] } };
  assert.deepEqual((await apply('android', 'strings', strings)).resources.string, [{ $: { name: 'app_name' }, _: 'Clawket' }]);
  assert.deepEqual(await apply('android', 'strings', strings), strings);
  assert.deepEqual(await apply('android', 'strings', { resources: {} }), { resources: {} });
  const manifest = { manifest: { application: [{ $: { 'android:name': '.MainApplication', 'android:supportsRtl': 'false' } }] } };
  assert.equal((await apply('android', 'manifest', manifest)).manifest.application[0].$['android:supportsRtl'], 'true');
  for (const rtl of [{ supportsRTL: false }, { forcesRTL: false }, { forcesRTL: true }]) {
    assert.match(validateAppConfig(makeAppConfig({ rtl }))[0], /omit static/);
  }
  const invalid = JSON.parse(makeAppConfig());
  invalid.expo.extra = { supportsRTL: true };
  assert.match(validateAppConfig(JSON.stringify(invalid))[0], /omit static/);
  delete invalid.expo.extra;
  invalid.expo.plugins = invalid.expo.plugins.filter(p => p !== './plugins/with-locales');
  assert.match(validateAppConfig(JSON.stringify(invalid))[0], /with-locales is required/);
});
