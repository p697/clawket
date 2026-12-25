import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import test from 'node:test';

const execFileAsync = promisify(execFile);
const sourceScript = fileURLToPath(new URL('./setup-mobile-node-modules.mjs', import.meta.url));

/** Runs the script in an empty repository whose root has `installed`, and checks that the phone resolves that package to it. */
async function assertLinked(installed, mobileDependencies) {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'clawket-mobile-node-modules-'));
  const fixtureScript = path.join(fixtureRoot, 'scripts', 'setup-mobile-node-modules.mjs');
  const mobileRoot = path.join(fixtureRoot, 'apps', 'mobile');
  const sourcePackage = path.join(fixtureRoot, 'node_modules', installed);
  const targetPackage = path.join(mobileRoot, 'node_modules', installed);

  try {
    await Promise.all([
      mkdir(path.dirname(fixtureScript), { recursive: true }),
      mkdir(mobileRoot, { recursive: true }),
      mkdir(sourcePackage, { recursive: true }),
    ]);
    await Promise.all([
      copyFile(sourceScript, fixtureScript),
      writeFile(path.join(mobileRoot, 'package.json'), JSON.stringify({ dependencies: mobileDependencies }), 'utf8'),
      writeFile(path.join(sourcePackage, 'fixture.txt'), 'linked', 'utf8'),
    ]);

    await execFileAsync(process.execPath, [fixtureScript]);

    assert.equal(await realpath(targetPackage), await realpath(sourcePackage));
    assert.equal(await readFile(path.join(targetPackage, 'fixture.txt'), 'utf8'), 'linked');
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

test('links Expo Modules Core for a clean hoisted install when it is only transitive', async () => {
  await assertLinked('expo-modules-core', { expo: 'fixture' });
});

test('links a workspace package and an npm package with a scope', async () => {
  const dependencies = { '@clawket/link': 'file:../../packages/link', '@noble/curves': 'fixture' };
  for (const installed of Object.keys(dependencies)) await assertLinked(installed, dependencies);
});

test('links a workspace package to its source', async () => {
  const fixtureRoot = await mkdtemp(path.join(tmpdir(), 'clawket-mobile-node-modules-'));
  const fixtureScript = path.join(fixtureRoot, 'scripts', 'setup-mobile-node-modules.mjs');
  const mobileRoot = path.join(fixtureRoot, 'apps', 'mobile');
  const workspacePackage = path.join(fixtureRoot, 'packages', 'inbox');
  const hoistedLink = path.join(fixtureRoot, 'node_modules', '@clawket', 'inbox');
  const targetPackage = path.join(mobileRoot, 'node_modules', '@clawket', 'inbox');

  try {
    await Promise.all(
      [fixtureScript, hoistedLink].map((file) => mkdir(path.dirname(file), { recursive: true })),
    );
    await Promise.all([mobileRoot, workspacePackage].map((folder) => mkdir(folder, { recursive: true })));
    await Promise.all([
      copyFile(sourceScript, fixtureScript),
      writeFile(
        path.join(mobileRoot, 'package.json'),
        JSON.stringify({ dependencies: { '@clawket/inbox': 'file:../../packages/inbox' } }),
        'utf8',
      ),
      symlink(workspacePackage, hoistedLink, 'junction'),
    ]);

    await execFileAsync(process.execPath, [fixtureScript]);
    await execFileAsync(process.execPath, [fixtureScript]);

    assert.equal(await realpath(targetPackage), await realpath(workspacePackage));
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
});
