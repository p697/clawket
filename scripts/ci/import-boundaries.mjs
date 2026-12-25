#!/usr/bin/env node
// Checks which workspace imports which against one table. It reads import, export-from,
// import(), require() and import types in every JavaScript and TypeScript file git knows,
// tests included. Paths that build scripts pass around as strings are not imports.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { isBuiltin } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE_FILE = /\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

const ANY = true;
const ENGINE_ENTRIES = ['index', 'client'];
const BUILD_OUTPUT = ['dist'];

/**
 * The source of truth for which workspace may import which. A document that repeats a row follows it.
 *
 * `may`: the workspaces a row imports, each with ANY or a list of modules. A module is named as
 * the package exports it: `packages/link/src/seal.ts` and `@clawket/link/seal` are both `seal`.
 * `page`: its shipped source also runs in a browser or a WebView, so it takes nothing from Node,
 * Electron, React Native or Expo. `npm`: the only npm packages its shipped source may import.
 * `planned`: the folder does not exist yet. The rest of the row applies from the first file on.
 */
export const BOUNDARIES = {
  'apps/bridge-cli': {
    may: {
      'packages/bridge-core': ANY,
      'packages/bridge-runtime': ANY,
      'packages/engine': ENGINE_ENTRIES,
      'packages/link': ANY,
    },
  },
  'apps/desktop': {
    may: {
      'apps/bridge-cli': ['desktop'],
      'apps/mobile': ANY,
      'packages/agent-protocol': ANY,
      'packages/engine': ENGINE_ENTRIES,
      'packages/inbox': ANY,
      'packages/link': ANY,
      'packages/ui': BUILD_OUTPUT,
    },
  },
  'apps/link-worker': { planned: true, may: { 'packages/link': ['limits'] } },
  'apps/mobile': {
    may: {
      'packages/agent-protocol': ANY,
      'packages/bridge-core': ['official-relay'],
      'packages/inbox': ANY,
      'packages/link': ['invite', 'seal', 'fingerprint', 'dh'],
      'packages/ui': BUILD_OUTPUT,
    },
  },
  'apps/relay-registry': { may: { 'packages/bridge-core': ['official-relay'], 'packages/relay-shared': ANY } },
  'apps/relay-worker': { may: { 'packages/relay-shared': ANY } },
  'apps/speech-worker': { may: {} },
  'packages/agent-protocol': { page: true, may: {} },
  'packages/bridge-core': { may: {} },
  'packages/bridge-runtime': { may: { 'packages/agent-protocol': ANY, 'packages/bridge-core': ANY } },
  'packages/engine': {
    planned: true,
    may: {
      'packages/agent-protocol': ANY,
      'packages/bridge-core': ANY,
      'packages/bridge-runtime': ['engine'],
      'packages/inbox': ANY,
      'packages/link': ANY,
    },
  },
  'packages/inbox': { planned: true, page: true, may: { 'packages/agent-protocol': ANY } },
  'packages/link': { planned: true, page: true, npm: ['@noble/'], may: {} },
  'packages/relay-shared': { may: {} },
  'packages/ui': { planned: true, page: true, may: { 'packages/inbox': ANY, 'packages/link': ANY } },
};

/** Single files that cross a boundary on purpose. One that no longer does fails until it is removed. */
export const EXCEPTIONS = {
  // Feeds the Bridge's catalog to the phone's own reader, so both ends agree on one format.
  'packages/bridge-runtime/src/session-catalog.test.ts': 'apps/mobile',
};

const workspaceOf = (file) => file.split('/').slice(0, 2).join('/');

/** Every module specifier in one file, with its line. Throws on source that does not parse. */
export function importsOf(file, text) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  // A half-parsed file could hide an import.
  if (source.parseDiagnostics.length > 0) {
    throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, ' ')}`);
  }
  const found = [];
  const add = (node) => {
    if (node && ts.isStringLiteralLike(node)) {
      found.push({ specifier: node.text, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
  };
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) add(node.argument.literal);
    else if (ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword
      || (ts.isIdentifier(node.expression) && node.expression.text === 'require'))) add(node.arguments[0]);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** The workspace and module a specifier names, or null for anything outside apps/ and packages/. */
export function resolveImport(file, specifier, names) {
  let target;
  if (specifier.startsWith('.')) {
    target = path.posix.join(path.posix.dirname(file), specifier);
    if (!/^(?:apps|packages)\/[^/]/.test(target)) return null;
  } else {
    const [name] = /^(?:@[^/]+\/)?[^/]+/.exec(specifier) ?? [];
    // An unknown name in our own scope is a package without a folder, never an npm package.
    if (!names.has(name)) return name?.startsWith('@clawket/') ? { workspace: name, module: '' } : null;
    target = names.get(name) + specifier.slice(name.length);
  }
  const module = target.split('/').slice(2).join('/')
    .replace(/^src(?:\/|$)/, '').replace(SOURCE_FILE, '').replace(/(?:^|\/)index$/, '') || 'index';
  return { workspace: workspaceOf(target), module };
}

/** Names of the packages in `manifests`, plus a failure for each one that cannot be read. */
function packageNames(manifests, failures) {
  const names = new Map();
  for (const { path: file, text } of manifests) {
    try {
      const { name } = JSON.parse(text);
      if (typeof name !== 'string' || !name) throw new Error('it has no name');
      names.set(name, workspaceOf(file));
    } catch (error) {
      failures.push(`${file}: ${error.message}`);
    }
  }
  return names;
}

function checkFile({ path: file, text }, names, row, exception) {
  const workspace = workspaceOf(file);
  const shipped = file.startsWith(`${workspace}/src/`) && !TEST_FILE.test(file);
  const result = { imports: 0, crossing: 0, usedException: false, failures: [] };
  for (const { specifier, line } of importsOf(file, text)) {
    result.imports += 1;
    const fail = (reason) => result.failures.push(`${file}:${line}: ${workspace} may not import ${specifier}${reason}`);
    const target = resolveImport(file, specifier, names);
    if (!target) {
      if (!shipped || specifier.startsWith('.')) continue;
      if (row.page && (isBuiltin(specifier) || /^@?(?:electron|expo|react-native)(?:$|[-/])/.test(specifier))) {
        fail('; its source also runs in a page');
      } else if (row.npm && !row.npm.some((prefix) => specifier.startsWith(prefix))) {
        fail(`; its source uses only ${row.npm.join(', ')}`);
      }
      continue;
    }
    if (target.workspace === workspace) continue;
    result.crossing += 1;
    if (exception === target.workspace) {
      result.usedException = true;
      continue;
    }
    const allowed = row.may[target.workspace];
    if (!allowed) fail(` (${target.workspace})`);
    else if (allowed !== ANY && !allowed.some((entry) => target.module === entry || target.module.startsWith(`${entry}/`))) {
      fail(`; of ${target.workspace} it may import only ${allowed.join(', ')}`);
    }
  }
  return result;
}

/**
 * Checks `files` ({ path, text } of every source file under apps/ and packages/) and the
 * workspaces' `manifests` (their package.json, same shape) against the table.
 */
export function checkBoundaries({ files, manifests }, boundaries = BOUNDARIES, exceptions = EXCEPTIONS) {
  const failures = [];
  const names = packageNames(manifests, failures);
  const withManifest = new Set(manifests.map(({ path: file }) => workspaceOf(file)));
  const present = new Set([...withManifest, ...files.map(({ path: file }) => workspaceOf(file))]);
  const planned = [];

  for (const workspace of present) {
    if (!boundaries[workspace]) failures.push(`${workspace}: has no row in the import table`);
    if (!withManifest.has(workspace)) failures.push(`${workspace}: has no package.json`);
  }
  for (const [workspace, row] of Object.entries(boundaries)) {
    if (row.planned && !present.has(workspace)) {
      planned.push(workspace);
      continue;
    }
    if (row.planned) failures.push(`${workspace}: now exists; remove \`planned\` from its row and add its checks (docs/ci.md, "Adding a workspace")`);
    const own = files.filter(({ path: file }) => file.startsWith(row.page ? `${workspace}/src/` : `${workspace}/`));
    if (own.length === 0) failures.push(`${workspace}: no source files were found`);
  }

  let imports = 0;
  let crossing = 0;
  const unused = new Set(Object.keys(exceptions));
  for (const file of files) {
    const row = boundaries[workspaceOf(file.path)];
    if (!row) continue;
    try {
      const result = checkFile(file, names, row, exceptions[file.path]);
      imports += result.imports;
      crossing += result.crossing;
      if (result.usedException) unused.delete(file.path);
      failures.push(...result.failures);
    } catch (error) {
      failures.push(error.message);
    }
  }
  for (const file of unused) failures.push(`${file}: its exception is unused; remove it`);
  if (imports === 0) failures.push('no imports were found');
  return { failures, planned, workspaces: present.size, files: files.length, imports, crossing };
}

/** Tracked and new files; what git ignores (dependencies, build output, native folders) is left out. */
function readRepository(root) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'apps', 'packages'], {
    cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const read = (file) => ({ path: file, text: readFileSync(path.join(root, file), 'utf8') });
  const paths = [...new Set(listed.split('\0'))].filter((file) => file && existsSync(path.join(root, file)));
  return {
    files: paths.filter((file) => SOURCE_FILE.test(file)).map(read),
    manifests: paths.filter((file) => /^[^/]+\/[^/]+\/package\.json$/.test(file)).map(read),
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkBoundaries(readRepository(REPOSITORY_ROOT));
  console.log(`import boundaries: checked ${result.files} files in ${result.workspaces} workspaces; `
    + `${result.crossing} of ${result.imports} imports cross into another workspace`);
  if (result.planned.length) console.log(`not created yet: ${result.planned.join(', ')}`);
  if (result.failures.length) {
    for (const failure of result.failures) console.error(`  ${failure}`);
    console.error(`import boundaries failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
