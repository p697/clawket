#!/usr/bin/env node
// Checks what the engine's own type check cannot: that it uses packages/bridge-runtime through public members
// only, that src/platform is the only place that runs a program of the operating system, and that src/client.ts
// loads no Agent code, because every `clawket status` loads the client. Which workspace it may import is a row of scripts/ci/import-boundaries.mjs. Tests are left out: they build broken objects
// and start processes on purpose.

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = 'packages/engine/src/';
const PLATFORM = `${SOURCE}platform/`;
const CLIENT = `${SOURCE}client.ts`;
const RUNTIME = '@clawket/bridge-runtime';

/** Names that mean nothing but the program. Others, such as `open`, cannot be run without child_process. */
const PROGRAMS = new Set([
  'avahi-resolve', 'cmd', 'cscript', 'defaults', 'explorer', 'gdbus', 'gsettings', 'hostnamectl', 'icacls', 'ioreg',
  'launchctl', 'lsof', 'networksetup', 'osascript', 'pgrep', 'pkill', 'plutil', 'powershell', 'pwsh', 'qlmanage',
  'rundll32', 'schtasks', 'scutil', 'sips', 'sw_vers', 'systemctl', 'systemd-run', 'sysctl', 'taskkill', 'tasklist',
  'whoami', 'wmic', 'xdg-mime', 'xdg-open',
]);
const isProgram = (text) => /^\/(?:usr\/)?(?:local\/)?s?bin\/./.test(text) || /^\/System\//.test(text)
  || PROGRAMS.has(text.replace(/\.exe$/i, '').toLowerCase());

const isAssignment = (node) => ts.isBinaryExpression(node)
  && node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && node.operatorToken.kind <= ts.SyntaxKind.LastAssignment;
const isAssertion = (node) => ts.isAsExpression(node) || ts.isTypeAssertionExpression(node);
const isAccess = (node) => ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
const contains = (node, test) => test(node) || Boolean(ts.forEachChild(node, (child) => contains(child, test) || undefined));
const bare = (node) => (ts.isParenthesizedExpression(node) || ts.isNonNullExpression(node) || isAssertion(node) ? bare(node.expression) : node);

const inside = (node) => (ts.isParenthesizedExpression(node) ? inside(node.expression) : node);

/** Names in this file that stand for something of bridge-runtime: imported ones, and values declared with them. */
function runtimeNames(source) {
  const imported = new Set();
  for (const node of source.statements) {
    if (!ts.isImportDeclaration(node) || !node.moduleSpecifier.text.startsWith(RUNTIME) || !node.importClause) continue;
    const { name, namedBindings } = node.importClause;
    if (name) imported.add(name.text);
    if (namedBindings && ts.isNamespaceImport(namedBindings)) imported.add(namedBindings.name.text);
    if (namedBindings && ts.isNamedImports(namedBindings)) for (const element of namedBindings.elements) imported.add(element.name.text);
  }
  const values = new Set(imported);
  const mentions = (node) => node && contains(node, (inner) => ts.isIdentifier(inner) && imported.has(inner.text));
  const visit = (node) => {
    const declares = ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isPropertyDeclaration(node) || ts.isPropertySignature(node);
    if (declares && ts.isIdentifier(node.name) && (mentions(node.type) || mentions(node.initializer))) values.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  if (imported.size > 0) visit(source);
  return { imported, values };
}

/** The problems of one file, each with its line. */
export function problemsOf({ path: file, text }) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  // A half-parsed file could hide a problem.
  if (source.parseDiagnostics.length > 0) {
    return [`${file}: ${ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, ' ')}`];
  }
  const found = [];
  const fail = (node, reason) => {
    found.push(`${file}:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}: ${reason}`);
  };
  const { imported, values } = runtimeNames(source);
  /** Whether an expression is, or is a member of, something of bridge-runtime. */
  const isRuntime = (node) => {
    const target = bare(node);
    if (ts.isIdentifier(target)) return values.has(target.text);
    if (ts.isPropertyAccessExpression(target)) return values.has(target.name.text) || isRuntime(target.expression);
    return ts.isElementAccessExpression(target) && isRuntime(target.expression);
  };

  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.AnyKeyword) fail(node, '`any` switches off the check of private members; use a type or `unknown`');
    if (isAssertion(node) && isAssertion(inside(node.expression))) fail(node, 'a double assertion can reach private members; narrow the value instead');
    if (ts.isElementAccessExpression(node) && ts.isStringLiteralLike(node.argumentExpression)
      && /^[A-Za-z_$][\w$]*$/.test(node.argumentExpression.text)) {
      fail(node, `['${node.argumentExpression.text}'] can reach a private member; write .${node.argumentExpression.text}`);
    }
    if (isAssignment(node) && isAccess(bare(node.left)) && isRuntime(bare(node.left).expression)) fail(node, 'a member of bridge-runtime may not be replaced');
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.arguments.length > 0
      && /^(?:Object|Reflect)$/.test(node.expression.expression.getText(source))
      && /^(?:assign|define\w*|set\w*|deleteProperty)$/.test(node.expression.name.text) && isRuntime(node.arguments[0])) {
      fail(node, 'a member of bridge-runtime may not be replaced');
    }
    if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ExtendsKeyword && ts.isClassLike(node.parent)
      && node.types.some((type) => contains(type.expression, (inner) => ts.isIdentifier(inner) && imported.has(inner.text)))) {
      fail(node, 'a class of bridge-runtime may not be extended, because that replaces its methods');
    }
    if (ts.isStringLiteralLike(node) && !file.startsWith(PLATFORM)) {
      if (/^(?:node:)?child_process$/.test(node.text)) fail(node, 'only src/platform starts programs');
      else if (isProgram(node.text)) fail(node, `only src/platform names a program of the operating system, such as ${node.text}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const match of text.matchAll(/@ts-(?:ignore|expect-error|nocheck)\b/g)) {
    found.push(`${file}:${text.slice(0, match.index).split('\n').length}: ${match[0]} hides what this check looks for`);
  }
  return found;
}

/** What a file loads when it runs. Types are gone by then. */
function loadedBy({ path: file, text }) {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const loaded = [];
  const visit = (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      const clause = ts.isImportDeclaration(node) ? node.importClause : node;
      const named = ts.isImportDeclaration(node) ? clause?.namedBindings : clause.exportClause;
      const elements = named && (ts.isNamedImports(named) || ts.isNamedExports(named)) ? named.elements : undefined;
      const onlyTypes = clause?.isTypeOnly || (!clause?.name && elements?.length > 0 && elements.every((element) => element.isTypeOnly));
      if (node.moduleSpecifier && !onlyTypes) loaded.push(node.moduleSpecifier.text);
    } else if (ts.isCallExpression(node) && node.arguments.length > 0 && ts.isStringLiteralLike(node.arguments[0])
      && (node.expression.kind === ts.SyntaxKind.ImportKeyword || node.expression.getText(source) === 'require')) {
      loaded.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return loaded;
}

/** Everything the client loads, by way of the files it takes from. */
function clientProblems(files) {
  const byPath = new Map(files.map((file) => [file.path, file]));
  if (!byPath.has(CLIENT)) return [`${CLIENT}: the client was not found`];
  const ways = new Map([[CLIENT, CLIENT]]);
  const problems = [];
  for (const [file, way] of ways) {
    for (const name of loadedBy(byPath.get(file))) {
      if (name.startsWith(RUNTIME)) problems.push(`${way}: the client may not load ${name}`);
      if (!name.startsWith('.')) continue;
      const target = path.posix.join(path.posix.dirname(file), name);
      const found = [target, `${target}.ts`, `${target}/index.ts`].find((candidate) => byPath.has(candidate));
      if (found && !ways.has(found)) ways.set(found, `${way} > ${found.slice(SOURCE.length)}`);
      // Following only half of the way would let the rest through.
      if (!found && !name.endsWith('.json')) problems.push(`${way}: ${name} was not found`);
    }
  }
  return problems;
}

/** Checks the engine's shipped source, given as `{ path, text }` of every file in packages/engine/src. */
export function checkEngine(files) {
  const shipped = files.filter(({ path: file }) => file.startsWith(SOURCE) && /\.[cm]?tsx?$/.test(file) && !/\.test\.[cm]?tsx?$/.test(file));
  if (shipped.length === 0) return { files: 0, platform: 0, failures: [`${SOURCE}: no source files were found`] };
  const failures = [...shipped.flatMap(problemsOf), ...clientProblems(shipped)];
  return { files: shipped.length, platform: shipped.filter(({ path: file }) => file.startsWith(PLATFORM)).length, failures };
}

/** Tracked and new files, without what git ignores. */
function readEngine(root) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', SOURCE], { cwd: root, encoding: 'utf8' });
  return [...new Set(listed.split('\0'))].filter((file) => file && existsSync(path.join(root, file)))
    .map((file) => ({ path: file, text: readFileSync(path.join(root, file), 'utf8') }));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkEngine(readEngine(REPOSITORY_ROOT));
  console.log(`engine boundary: checked ${result.files} source files, ${result.platform} of them in src/platform`);
  for (const failure of result.failures) console.error(`  ${failure}`);
  if (result.failures.length > 0) {
    console.error(`engine boundary failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
