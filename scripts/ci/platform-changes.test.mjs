import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { affectsDesktop, changedPaths, postinstallScripts, macosMatrix, nativeInputs, needsSimulator } from './platform-changes.mjs';

const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

test('mobile, documentation and speech-only changes skip the desktop suites', () => {
  for (const paths of [
    ['apps/mobile/src/components/ui/Button.tsx', 'apps/mobile/AGENTS.md'],
    ['docs/3.0/PROGRESS.md', 'README.md', 'README.zh-CN.md', 'AGENTS.md'],
    ['apps/mobile/scripts/check-ui-style.mjs', '.gitignore'],
    ['apps/speech-worker/src/index.ts'],
  ]) {
    assert.equal(affectsDesktop(paths, manifest).desktop, false, paths.join(', '));
  }
});

test('Bridge, Relay, shared package, install, test and workflow changes run them', () => {
  for (const entry of [
    'apps/bridge-cli/src/index.ts',
    'apps/desktop/src/main.ts',
    'apps/relay-worker/src/index.ts',
    'apps/link-worker/src/index.ts',
    'packages/agent-protocol/src/index.ts',
    'scripts/bridge/local-model-supervisor.mjs',
    'tests/compat/PINNED.md',
    '.github/workflows/required-checks.yml',
    'package-lock.json',
    'tsconfig.bridge-base.json',
    'a-new-root-config.json',
  ]) {
    const decision = affectsDesktop(['apps/mobile/App.tsx', entry], manifest);
    assert.equal(decision.desktop, true, entry);
    assert.deepEqual(decision.matched, [entry]);
  }
});

test('a client page change skips the desktop suites and every other new workspace package runs them', () => {
  const page = ['packages/ui/src/styles/base.css', 'packages/ui/src/locales/de.json', 'packages/ui/package.json'];
  assert.equal(affectsDesktop(page, manifest).desktop, false);
  for (const entry of [
    'packages/inbox/src/key.ts',
    'packages/link/src/noise.ts',
    'packages/engine/src/index.ts',
    'packages/ui-tools/index.ts',
    'package-lock.json',
  ]) {
    assert.deepEqual(affectsDesktop([...page, entry], manifest).matched, [entry]);
  }
});

test('a file moved into the client page still counts where it came from', (t) => {
  const root = mkdtempSync(path.join(tmpdir(), 'clawket-platform-changes-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete env[name];
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], { cwd: root, env, encoding: 'utf8' }).trim();
  const commit = () => {
    git('add', '-A');
    git('commit', '--quiet', '-m', 'fixture');
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet');
  for (const folder of ['packages/engine/src', 'packages/ui/src']) mkdirSync(path.join(root, folder), { recursive: true });
  writeFileSync(path.join(root, 'packages/engine/src/wire.ts'), 'export const wire = 1;\n'.repeat(20));
  const base = commit();
  renameSync(path.join(root, 'packages/engine/src/wire.ts'), path.join(root, 'packages/ui/src/wire.ts'));
  const moved = commit();
  writeFileSync(path.join(root, 'packages/engine/src/\u732b.ts'), 'export {};\n');
  const added = commit();

  const paths = changedPaths(base, moved, root);
  assert.deepEqual(paths, ['packages/engine/src/wire.ts', 'packages/ui/src/wire.ts']);
  assert.deepEqual(affectsDesktop(paths, manifest).matched, ['packages/engine/src/wire.ts']);
  assert.deepEqual(affectsDesktop(changedPaths(moved, added, root), manifest).matched, ['packages/engine/src/\u732b.ts']);
  assert.equal(changedPaths(base, 'f'.repeat(40), root), null);
  assert.equal(changedPaths(undefined, moved, root), null);
  assert.equal(changedPaths(base, moved, root, 'schedule'), null);
  assert.equal(changedPaths('0'.repeat(40), moved, root, 'push'), null);
  git('checkout', '--quiet', '--detach', base);
  writeFileSync(path.join(root, 'README.md'), 'changed');
  const other = commit();
  assert.deepEqual(changedPaths(moved, other, root), ['README.md']);
  assert.deepEqual(changedPaths(moved, other, root, 'push'), ['README.md', ...paths]);
  assert.equal(affectsDesktop(changedPaths(moved, other, root, 'push'), manifest).desktop, true);
});

test('scripts the root postinstall runs count as desktop changes', () => {
  const scripts = postinstallScripts(manifest);
  assert.ok(scripts.includes('apps/mobile/scripts/patch-expo-sharing.mjs'), scripts.join(', '));
  assert.equal(affectsDesktop(['apps/mobile/scripts/patch-expo-sharing.mjs'], manifest).desktop, true);
  assert.deepEqual(postinstallScripts({ scripts: { postinstall: 'node a.mjs && node dir/b.js' } }), ['a.mjs', 'dir/b.js']);
  assert.deepEqual(postinstallScripts({}), []);
});

test('an unknown or corrupted change list runs the desktop jobs', () => {
  for (const paths of [undefined, null, [], [''], 'apps/mobile/App.tsx', [42]]) {
    assert.equal(affectsDesktop(paths, manifest).desktop, true, JSON.stringify(paths));
  }
});


test('a lightweight macOS check retains the protected name, real runs can compare both architectures', () => {
  const skip = macosMatrix(affectsDesktop(['apps/mobile/App.tsx'], manifest), true);
  assert.deepEqual(skip.include, [{ os: 'macos-latest', suite: 'all', runner: 'ubuntu-latest', runDesktop: false }]);
  const decision = affectsDesktop(['.github/workflows/required-checks.yml'], manifest);
  assert.deepEqual(macosMatrix(decision).include.map(item => item.runner), ['macos-26-intel']);
  assert.deepEqual(macosMatrix(decision, true).include, [
    { os: 'macos-latest', suite: 'all', runner: 'macos-26-intel', runDesktop: true },
    { os: 'macos-arm64', suite: 'all', runner: 'macos-26', runDesktop: true },
  ]);
});

test('invalid desktop decisions and manifests require real checks', () => {
  for (const input of [undefined, null, {}, { desktop: 'false' }, { desktop: 0 }, { desktop: null }]) {
    assert.equal(macosMatrix(input).include[0].runDesktop, true);
    assert.equal(affectsDesktop(['README.md'], input).desktop, true);
  }
});

test('only the Swift history sample can omit the simulator among native inputs', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/native-apple.yml', import.meta.url), 'utf8');
  const paths = [...workflow.matchAll(/^      - ([^'\s]+)$/gm)].map(m => m[1].replace(/\*\*$/, ''));
  assert.deepEqual(paths, nativeInputs);
  assert.match(workflow, /paths: \*native-paths/);
  assert.match(workflow, /- '!\*\*\/\*\.md'/);
  const sample = 'packages/apple/Tests/ClawketRuntimeTests/Fixtures/sdk-history.json';
  assert.equal(needsSimulator([sample, 'packages/apple/AGENTS.md', 'packages/bridge-runtime/src/a.ts']), false);
  for (const path of nativeInputs) assert.equal(needsSimulator([sample, path + 'file']), true);
  for (const paths of [null, undefined, [], [''], [sample, null], ['unknown'], 'invalid']) {
    assert.equal(needsSimulator(paths), true);
  }
});
