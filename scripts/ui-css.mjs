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
  'parts/menu.tsx left': 'opens where the pointer was, which counts from the left in every language',
  'parts/tile.tsx font-size': 'the letter that stands in for a picture is as large as its box, which is in pixels',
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
  if (prop === 'translate' && !/^(?:0(?:px|%)?|none|inherit|initial|unset)$/.test(parts[0]) && !parts[0].includes('var(--dir)')) {
    return 'is not multiplied by var(--dir)';
  }
  return prop === 'transform' ? moves(value) : undefined;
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

const dashed = (name) => name.replace(/['"]/g, '').replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/** Every style a script writes: `style` of an element, `x.style.name = value` and `x.style.setProperty(name, value)`. */
function wrongInScript({ path: file, text }) {
  const kind = file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const tree = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, kind);
  const found = [];
  const add = (node, property, reason) =>
    found.push({ line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, property, reason });

  const named = new Map();
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      named.set(node.name.text, [...(named.get(node.name.text) ?? []), node.initializer]);
    }
    ts.forEachChild(node, collect);
  };
  collect(tree);

  const property = (node, name, value) => {
    if (value && ts.isConditionalExpression(value)) {
      property(node, name, value.whenTrue);
      property(node, name, value.whenFalse);
      return;
    }
    const written = value && (ts.isStringLiteralLike(value) || ts.isTemplateExpression(value));
    const reason = wrongWith({ prop: name, value: written ? value.getText().slice(1, -1).replace(/\$\{[^}]*\}/g, '1') : '' }, new Set());
    // `moves` reads every text of the file below, so a transform is not reported twice.
    if (reason && name !== 'transform') add(node, name, reason);
    // React and the browser turn a bare number into pixels, except for `line-height`.
    else if (value && !written && TEXT_SIZE.test(name) && name !== 'line-height') {
      add(node, name, 'may fix the size of text; write it out in rem');
    }
  };
  const seen = new Set();
  /** Follows a style through names of the same file, choices and `...`. What it cannot follow is a failure. */
  const style = (node) => {
    if (seen.has(node)) return;
    seen.add(node);
    if (ts.isObjectLiteralExpression(node)) {
      for (const part of node.properties) {
        if (ts.isSpreadAssignment(part)) style(part.expression);
        else if (ts.isPropertyAssignment(part) && !ts.isComputedPropertyName(part.name)) property(part, dashed(part.name.getText()), part.initializer);
        else if (ts.isShorthandPropertyAssignment(part)) property(part, dashed(part.name.text), named.get(part.name.text)?.[0] ?? part.name);
        else add(part, 'style', 'has a name this check cannot read; write it out');
      }
    } else if (ts.isConditionalExpression(node)) [node.whenTrue, node.whenFalse].forEach(style);
    else if (ts.isBinaryExpression(node)) {
      // The left side of `&&` is only a condition.
      if (node.operatorToken.kind !== ts.SyntaxKind.AmpersandAmpersandToken) style(node.left);
      style(node.right);
    } else if (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isSatisfiesExpression(node)) style(node.expression);
    else if (ts.isIdentifier(node) && named.has(node.text)) named.get(node.text).forEach(style);
    else if (node.getText() !== 'undefined') add(node, 'style', 'comes from where this check cannot read it; write it out in this file');
  };
  const visit = (node) => {
    if (ts.isJsxAttribute(node) && node.name.getText() === 'style' && node.initializer?.expression) style(node.initializer.expression);
    if (ts.isPropertyAccessExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'style') {
      const assigned = ts.isBinaryExpression(node.parent) && node.parent.left === node ? node.parent.right : undefined;
      property(node, dashed(node.name.text), assigned);
    }
    if (ts.isCallExpression(node) && /\.style\.setProperty$/.test(node.expression.getText()) && ts.isStringLiteralLike(node.arguments[0])) {
      property(node, node.arguments[0].text, node.arguments[1]);
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const reason = moves(node.getText().replace(/\$\{[^}]*\}/g, '1'));
      if (reason) add(node, 'transform', reason);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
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
  if (!scripts.some(({ path: file }) => file.endsWith('.tsx'))) failures.push('no component was found');
  return { failures, declarations, selectors: selectors.length, files: styles.length, scripts: scripts.length };
}

function readSource(folder) {
  const read = (end) => readdirSync(folder, { recursive: true }).filter((file) => file.endsWith(end)).sort()
    .map((file) => ({ path: file.split(path.sep).join('/'), text: readFileSync(path.join(folder, file), 'utf8') }));
  return { styles: read('.css'), scripts: [...read('.ts'), ...read('.tsx')] };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkStyles(readSource(path.join(REPOSITORY_ROOT, SOURCE)));
  console.log(`page styles: checked ${result.declarations} declarations and ${result.selectors} selectors in ${result.files} files, `
    + `and the styles that ${result.scripts} scripts write`);
  if (result.failures.length) {
    for (const failure of result.failures) console.error(`  ${failure}`);
    console.error(`page styles failed: ${result.failures.length} problems`);
    process.exitCode = 1;
  }
}
