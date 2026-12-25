import assert from 'node:assert/strict';
import test from 'node:test';
import { BOUNDARIES, EXCEPTIONS, checkBoundaries, importsOf, resolveImport } from './import-boundaries.mjs';

const NAMES = {
  'apps/bridge-cli': '@p697/clawket',
  'apps/desktop': '@clawket/desktop',
  'apps/link-worker': '@clawket/link-worker',
  'apps/mobile': 'clawket',
  'apps/relay-registry': '@clawket/registry-worker',
  'apps/relay-worker': '@clawket/relay-worker',
  'apps/speech-worker': '@clawket/speech-worker',
  'packages/agent-protocol': '@clawket/agent-protocol',
  'packages/bridge-core': '@clawket/bridge-core',
  'packages/bridge-runtime': '@clawket/bridge-runtime',
  'packages/engine': '@clawket/engine',
  'packages/inbox': '@clawket/inbox',
  'packages/link': '@clawket/link',
  'packages/relay-shared': '@clawket/shared',
  'packages/ui': '@clawket/ui',
};
const names = new Map(Object.entries(NAMES).map(([workspace, name]) => [name, workspace]));
/** The table once every package exists, so the rules of the new ones are proved before they land. */
const everyRow = Object.fromEntries(Object.entries(BOUNDARIES).map(([workspace, row]) => [workspace, { ...row, planned: false }]));

/** A repository with one valid file and a manifest in each workspace, plus `extra` files. */
function repository(extra = {}, workspaces = Object.keys(NAMES)) {
  const texts = { ...Object.fromEntries(workspaces.map((workspace) => [`${workspace}/src/index.ts`, "import './local';"])), ...extra };
  return {
    files: Object.entries(texts).map(([path, text]) => ({ path, text })),
    manifests: workspaces.map((workspace) => ({ path: `${workspace}/package.json`, text: JSON.stringify({ name: NAMES[workspace] }) })),
  };
}
const failuresFor = (extra) => checkBoundaries(repository(extra), everyRow, {}).failures;
const importing = (workspace, specifier) => failuresFor({ [`${workspace}/src/probe.ts`]: `\nimport { x } from '${specifier}';` });

const ALLOWED = {
  'apps/bridge-cli': ['@clawket/bridge-core', '@clawket/bridge-runtime', '@clawket/engine', '@clawket/engine/client', '@clawket/link', '@clawket/link/invite'],
  'apps/desktop': ['@clawket/agent-protocol', '@clawket/inbox', '@clawket/engine/client', '@clawket/link', '@clawket/ui/dist/ui.js', '../../mobile/src/web-access/channel', '../../bridge-cli/src/desktop/host'],
  'apps/link-worker': ['@clawket/link/limits'],
  'apps/mobile': [
    '@clawket/agent-protocol', '@clawket/inbox', '@clawket/link/invite', '@clawket/link/seal', '@clawket/link/fingerprint',
    '@clawket/link/dh', '@clawket/ui/dist/ui.js', '../../../packages/bridge-core/src/official-relay',
  ],
  'apps/relay-registry': ['@clawket/shared', '../../../packages/bridge-core/src/official-relay'],
  'apps/relay-worker': ['@clawket/shared'],
  'apps/speech-worker': [],
  'packages/agent-protocol': [],
  'packages/bridge-core': ['node:fs', 'tweetnacl'],
  'packages/bridge-runtime': ['@clawket/agent-protocol', '@clawket/bridge-core'],
  'packages/engine': ['@clawket/inbox', '@clawket/link', '@clawket/bridge-runtime/engine', '@clawket/bridge-core', '@clawket/agent-protocol', 'node:fs'],
  'packages/inbox': ['@clawket/agent-protocol'],
  'packages/link': ['@noble/curves/ed25519'],
  'packages/relay-shared': [],
  'packages/ui': ['@clawket/inbox', '@clawket/link', 'react', 'lucide-react'],
};
const REFUSED = {
  'apps/bridge-cli': ['@clawket/ui', 'clawket', '@clawket/engine/hub', '../../../packages/engine/src/hub'],
  'apps/desktop': ['@clawket/bridge-runtime', '@clawket/ui', '../../../packages/ui/src/main', '@p697/clawket', '../../bridge-cli/src/index', '@clawket/engine/hub'],
  'apps/link-worker': ['@clawket/link', '@clawket/link/invite', '@clawket/shared', '../../relay-worker/src/index'],
  'apps/mobile': [
    '@clawket/link', '@clawket/link/channel', '../../../packages/link/src/noise', '@clawket/ui', '../../../packages/ui/src/host/phone',
    '@clawket/engine', '@clawket/bridge-runtime', '@clawket/bridge-core', '../../../packages/bridge-core/src/index', '../../desktop/src/chat',
  ],
  'apps/relay-registry': ['@clawket/bridge-core', '@clawket/bridge-runtime', '@clawket/relay-worker'],
  'apps/relay-worker': ['@clawket/bridge-core', '@clawket/registry-worker'],
  'apps/speech-worker': ['@clawket/shared'],
  'packages/agent-protocol': ['@clawket/bridge-core', 'node:fs', 'react-native'],
  'packages/bridge-core': ['@clawket/bridge-runtime', '@clawket/agent-protocol'],
  'packages/bridge-runtime': ['clawket', '../../../apps/mobile/src/utils/message-display', '@clawket/engine'],
  'packages/engine': ['../../../apps/mobile/src/utils/message-display', '../../../apps/bridge-cli/src/index', '@clawket/bridge-runtime', '@clawket/ui', '@clawket/shared'],
  'packages/inbox': ['@clawket/link', '../../../apps/mobile/src/utils/message-display', 'fs/promises', 'node:path', 'electron', 'expo-haptics', '@react-native-async-storage/async-storage'],
  'packages/link': ['@clawket/inbox', '@clawket/agent-protocol', '@clawket/bridge-core', 'ws', 'tweetnacl', 'node:crypto'],
  'packages/relay-shared': ['@clawket/agent-protocol'],
  'packages/ui': ['@clawket/engine', '@clawket/agent-protocol', '../../../apps/mobile/src/theme/theme', 'node:fs', 'electron', 'react-native', '@expo/vector-icons'],
};

test('every row accepts its imports and refuses the others', (t) => {
  assert.deepEqual(Object.keys(ALLOWED), Object.keys(BOUNDARIES));
  assert.deepEqual(Object.keys(REFUSED), Object.keys(BOUNDARIES));
  let accepted = 0;
  let refused = 0;
  for (const workspace of Object.keys(BOUNDARIES)) {
    for (const specifier of ALLOWED[workspace]) {
      assert.deepEqual(importing(workspace, specifier), [], `${workspace} imports ${specifier}`);
      accepted += 1;
    }
    assert.ok(REFUSED[workspace].length > 0, workspace);
    for (const specifier of REFUSED[workspace]) {
      const failures = importing(workspace, specifier);
      assert.equal(failures.length, 1, `${workspace} imports ${specifier}: ${failures.join('; ')}`);
      assert.ok(failures[0].startsWith(`${workspace}/src/probe.ts:2: ${workspace} may not import ${specifier}`), failures[0]);
      refused += 1;
    }
  }
  t.diagnostic(`verified ${accepted} accepted and ${refused} refused imports across ${Object.keys(BOUNDARIES).length} workspaces`);
});

test('tests and scripts follow the workspace rules but may use Node and npm', () => {
  assert.deepEqual(failuresFor({
    'packages/ui/build.mjs': "import { readFile } from 'node:fs/promises';",
    'packages/link/src/noise.test.ts': "import { readFileSync } from 'node:fs'; import { expect } from 'vitest';",
  }), []);
  for (const file of ['packages/link/src/noise.test.ts', 'packages/link/test/vectors.ts', 'packages/link/build.mjs']) {
    assert.equal(failuresFor({ [file]: "import '@clawket/inbox';" }).length, 1, file);
  }
});

test('every way of loading a module is read, and text that only looks like one is not', () => {
  const text = [
    "import a from '@clawket/a';", "import '@clawket/b';", "export { c } from '@clawket/c';", "export * from '@clawket/d';",
    "import e = require('@clawket/e');", "type F = import('@clawket/f').F;", "const g = await import('@clawket/g');",
    "const h = require('@clawket/h');", 'const i = import(`@clawket/i`);', "import type { J } from '@clawket/j';",
    "// import '@clawket/comment';", "const s = \"import '@clawket/string'\";", "load('@clawket/other');",
  ].join('\n');
  assert.deepEqual(importsOf('packages/x/src/x.ts', text).map(({ specifier, line }) => `${specifier}:${line}`),
    ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((name, index) => `@clawket/${name}:${index + 1}`));
});

test('a module has one name however it is reached', () => {
  const file = 'apps/mobile/src/deep/file.ts';
  for (const [specifier, module] of [
    ['@clawket/link', 'index'], ['@clawket/link/seal', 'seal'], ['../../../../packages/link', 'index'],
    ['../../../../packages/link/src', 'index'], ['../../../../packages/link/src/index.ts', 'index'],
    ['../../../../packages/link/src/seal.js', 'seal'], ['../../../../packages/link/dist/index.js', 'dist'],
  ]) {
    assert.deepEqual(resolveImport(file, specifier, names), { workspace: 'packages/link', module }, specifier);
  }
  for (const specifier of ['react', '@noble/hashes/sha2', '../../../../tests/fixtures/x.json', 'clawket-other']) {
    assert.equal(resolveImport(file, specifier, names), null, specifier);
  }
  assert.equal(importing('packages/engine', '@clawket/misspelled').length, 1);
});

test('missing, empty and malformed input fails', () => {
  assert.ok(checkBoundaries({ files: [], manifests: [] }).failures.includes('no imports were found'));
  const { files, manifests } = repository();
  const without = (workspace) => ({
    files: files.filter(({ path }) => !path.startsWith(`${workspace}/`)),
    manifests: manifests.filter(({ path }) => !path.startsWith(`${workspace}/`)),
  });
  for (const [input, expected] of [
    [without('apps/mobile'), 'apps/mobile: no source files were found'],
    [{ files: without('apps/mobile').files, manifests }, 'apps/mobile: no source files were found'],
    [{ files, manifests: without('packages/link').manifests }, 'packages/link: has no package.json'],
    [{ files, manifests: [...without('packages/link').manifests, { path: 'packages/link/package.json', text: '{}' }] }, 'packages/link/package.json: it has no name'],
    [{ files, manifests: [...without('packages/link').manifests, { path: 'packages/link/package.json', text: '{' }] }, /^packages\/link\/package\.json: .*JSON/],
    [{ files: [...without('packages/link').files, { path: 'packages/link/build.mjs', text: '' }], manifests }, 'packages/link: no source files were found'],
    [repository({ 'packages/ui/src/broken.tsx': "import { x from '@clawket/engine';" }), /^packages\/ui\/src\/broken\.tsx: /],
    [{ files: [...files, { path: 'packages/extra/src/index.ts', text: '' }], manifests }, 'packages/extra: has no row in the import table'],
  ]) {
    const { failures } = checkBoundaries(input, everyRow, {});
    assert.ok(failures.some((failure) => (typeof expected === 'string' ? failure === expected : expected.test(failure))), `${expected}: ${failures.join('; ')}`);
  }
});

test('a planned package is only announced until its folder exists, then its rules apply at once', () => {
  const table = { ...everyRow, 'packages/future': { planned: true, may: {} } };
  const before = checkBoundaries(repository(), table, {});
  assert.deepEqual([before.failures, before.planned], [[], ['packages/future']]);
  const { files, manifests } = repository({ 'packages/future/src/index.ts': "import 'clawket';" });
  const after = checkBoundaries({
    files, manifests: [...manifests, { path: 'packages/future/package.json', text: '{"name":"@clawket/future"}' }],
  }, table, {});
  assert.deepEqual(after.planned, []);
  assert.equal(after.failures.length, 2, after.failures.join('; '));
  assert.match(after.failures[0], /^packages\/future: now exists; remove `planned`/);
  assert.match(after.failures[1], /^packages\/future\/src\/index\.ts:1: packages\/future may not import clawket/);
});

test('an exception covers one file and one workspace, and fails once it is unused', () => {
  const [[file, target]] = Object.entries(EXCEPTIONS);
  const check = (text, path = file) => checkBoundaries(repository({ [path]: text }), everyRow, EXCEPTIONS).failures;
  const crossing = `import '${NAMES[target]}';`;
  assert.deepEqual(check(crossing), []);
  assert.deepEqual(check('export {};'), [`${file}: its exception is unused; remove it`]);
  assert.equal(check(`${crossing} import '@clawket/ui';`).length, 1);
  assert.equal(check(crossing, file.replace('.test.', '.other.test.')).length, 2);
});
