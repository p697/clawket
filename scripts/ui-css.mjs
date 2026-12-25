#!/usr/bin/env node
// Checks that the client page can be read from right to left and with large text: no style in
// packages/ui/src names a side of the screen, fixes a text size in pixels, or asks the browser what only
// the shell knows. Also that no class name means two things.

import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import postcss from 'postcss';
import ts from 'typescript';

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = 'packages/ui/src';

/** `file`, rule and property that may name a side or a size, and why. One that nothing uses any more fails. */
export const EXCEPTIONS = {
  'styles/base.css html font-size': 'the one place where the size of all text is set',
  'styles/base.css #app padding-left': 'a notch stays on its side of the device',
  'styles/base.css #app padding-right': 'a notch stays on its side of the device',
  'styles/parts.css .thumb left': 'placed by offsetLeft, which counts from the left in every language',
  'styles/parts.css @keyframes gaze transform': 'the eyes look to both sides',
  'styles/parts.css @keyframes scan transform': 'the eyes look to both sides',
  'parts/thumb.tsx transform': 'placed by offsetLeft, which counts from the left in every language',
};

const SIDE = /(?:^|-)(?:left|right)(?:-|$)/;
const SIDE_VALUE = /\b(?:left|right)\b/;
/** Properties whose value may be a side. */
const TAKES_SIDE = /^(?:text-align|text-align-last|float|clear|(?:mask|object|background)-position(?:-x)?|transform-origin|perspective-origin)$/;
const FOUR_SIDES = /^(?:margin|padding|inset|scroll-margin|scroll-padding|border-width|border-style|border-color)$/;
const TEXT_SIZE = /^(?:font|font-size|line-height|letter-spacing|word-spacing)$/;
/** The attributes of the root element answer everything else; see layout.ts and look.ts. */
const MAY_ASK = /^\(hover: ?hover\)$/;

/** What is wrong with a value that moves something along the line. */
function moves(value) {
  for (const [, name, first] of value.matchAll(/\b(translate(?:X|3d)?)\(\s*((?:[^(),]|\((?:[^()]|\([^()]*\))*\))+)/g)) {
    if (!/^0(?:px|%)?$/.test(first.trim()) && !first.includes('var(--dir)')) return `${name} is not multiplied by var(--dir)`;
  }
  return undefined;
}

function wrongWith({ prop, value }, textVariables) {
  if (SIDE.test(prop)) return 'names a side; use the inline-start and inline-end one';
  if (TAKES_SIDE.test(prop) && SIDE_VALUE.test(value)) return 'names a side; use start or end';
  if (/gradient\([^)]*\bto (?:left|right)\b/.test(value)) return 'points to a side';
  const parts = postcss.list.space(value.replace(/!important$/, '').trim());
  if (FOUR_SIDES.test(prop) && parts.length === 4 && parts[1] !== parts[3]) return 'differs between left and right';
  if (prop === 'border-radius' && !value.includes('/') && parts.length > 1) {
    const [topLeft, topRight = topLeft, bottomRight = topLeft, bottomLeft = topRight] = parts;
    if (topLeft !== topRight || bottomLeft !== bottomRight) return 'differs between left and right';
  }
  if (TEXT_SIZE.test(prop) || textVariables.has(prop)) {
    if (/\dpx/.test(value) && !/\drem/.test(value)) return 'fixes the size of text; use rem, with px only as a cap';
  }
  if (/\benv\(/.test(value)) return 'asks the browser for covered edges; use --sat, --sar, --sab, --sal';
  if (/url\(\s*["']?(?:https?:)?\/\//.test(value)) return 'loads from another host';
  return prop === 'transform' || prop === 'translate' ? moves(value) : undefined;
}

/** The rule a declaration stands in, as EXCEPTIONS names it. Inside keyframes, the name of the animation. */
function ruleOf(node) {
  for (let up = node.parent; up && up.type !== 'root'; up = up.parent) {
    if (up.type === 'atrule' && up.name === 'keyframes') return `@keyframes ${up.params}`;
  }
  return node.parent.selector ?? `@${node.parent.name}`;
}

/** Class names that stand alone as a part of the page, and also mark a state of another part. */
export function clashes(selectors) {
  const parts = new Set(selectors.map((selector) => /^\.([\w-]+)(?:::?[\w-]+(?:\([^)]*\))?)*$/.exec(selector)?.[1]).filter(Boolean));
  const states = selectors.flatMap((selector) => [...selector.matchAll(/\.[\w-]+((?:\.[\w-]+)+)/g)])
    .flatMap(([, rest]) => rest.slice(1).split('.'));
  return [...new Set(states)].filter((name) => parts.has(name));
}

function* wrongInScript({ path: file, text }) {
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found = [];
  const add = (node, property, reason) =>
    found.push({ line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, property, reason });
  const dashed = (name) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  const inStyle = (node) => {
    for (let up = node.parent; up; up = up.parent) if (ts.isJsxAttribute(up)) return up.name.getText() === 'style';
    return false;
  };
  const visit = (node) => {
    let property;
    if (ts.isPropertyAssignment(node) && inStyle(node)) property = dashed(node.name.getText().replace(/['"]/g, ''));
    if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'style') {
      property = dashed(node.name.text);
    }
    if (property && SIDE.test(property)) add(node, property, 'names a side; use the inline-start and inline-end one');
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const reason = moves(node.getText().replace(/\$\{[^}]*\}/g, '1'));
      if (reason) add(node, 'transform', reason);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  yield* found;
}

/** `styles` and `scripts` are `{ path, text }`, with paths relative to packages/ui/src. */
export function checkStyles({ styles, scripts }, exceptions = EXCEPTIONS) {
  const failures = [];
  const unused = new Set(Object.keys(exceptions));
  const report = (file, line, rule, property, reason) => {
    const name = [file, rule, property].filter(Boolean).join(' ');
    if (Object.hasOwn(exceptions, name)) unused.delete(name);
    else failures.push(`${file}:${line}: ${[rule, property].filter(Boolean).join(' ')} ${reason}`);
  };
  const trees = [];
  for (const { path: file, text } of styles) {
    try {
      trees.push({ file, tree: postcss.parse(text, { from: file }) });
    } catch (error) {
      failures.push(`${file}: ${error.reason ?? error.message}`);
    }
  }
  const textVariables = new Set();
  for (const { tree } of trees) {
    tree.walkDecls((decl) => {
      if (TEXT_SIZE.test(decl.prop)) for (const [, name] of decl.value.matchAll(/var\((--[\w-]+)/g)) textVariables.add(name);
    });
  }
  let declarations = 0;
  const selectors = [];
  for (const { file, tree } of trees) {
    tree.walkDecls((decl) => {
      declarations += 1;
      const reason = wrongWith(decl, textVariables);
      if (reason) report(file, decl.source.start.line, ruleOf(decl), decl.prop, reason);
    });
    tree.walkRules((rule) => {
      if (rule.parent.name !== 'keyframes') selectors.push(...rule.selectors);
    });
    tree.walkAtRules(({ name, params, source }) => {
      if (name === 'font-face') report(file, source.start.line, '@font-face', '', 'loads a font');
      if (name === 'media' && !MAY_ASK.test(params)) {
        report(file, source.start.line, `@media ${params}`, '', 'asks the browser; use the attributes of the root element');
      }
    });
  }
  for (const name of clashes(selectors)) failures.push(`.${name} is a part of its own and a state of another part`);
  for (const script of scripts) {
    for (const { line, property, reason } of wrongInScript(script)) report(script.path, line, '', property, reason);
  }
  for (const name of unused) failures.push(`the exception "${name}" is unused; remove it`);
  if (!declarations) failures.push('no declaration was found');
  if (!selectors.length) failures.push('no class name was found');
  if (!scripts.length) failures.push('no component was found');
  return { failures, declarations, selectors: selectors.length, files: styles.length, scripts: scripts.length };
}

function readSource(folder) {
  const read = (end) => readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(end)).sort()
    .map((file) => ({ path: file.split(path.sep).join('/'), text: readFileSync(path.join(folder, file), 'utf8') }));
  return { styles: read('.css'), scripts: read('.tsx') };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkStyles(readSource(path.join(REPOSITORY_ROOT, SOURCE)));
  console.log(`page styles: checked ${result.declarations} declarations and ${result.selectors} selectors in ${result.files} files, `
    + `and the inline styles of ${result.scripts} components`);
  if (result.failures.length) {
    for (const failure of result.failures) console.error(`  ${failure}`);
    console.error(`page styles failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
