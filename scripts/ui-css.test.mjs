import assert from 'node:assert/strict';
import test from 'node:test';
import { checkStyles, clashes } from './ui-css.mjs';

const GOOD = '.row { padding: 1px 2px; transform: translateX(calc(var(--dir) * 5px)); font-size: min(1rem, 20px); }';
const COMPONENT = 'export const A = () => <i style={{ width: 3, borderRadius: 4 }} />;';
const check = (css, tsx = COMPONENT, exceptions = {}) =>
  checkStyles({ styles: [{ path: 'a.css', text: css }], scripts: [{ path: 'a.tsx', text: tsx }] }, exceptions).failures;

test('passes styles that name no side', () => {
  assert.deepEqual(check(GOOD), []);
  assert.deepEqual(check('.a { margin: 0 auto; inset: 0 4px; border-radius: 4px 4px 0 0; transform: translate(0, 5px); }'), []);
  assert.deepEqual(check('.a { line-height: max(1.4, var(--lh)); --lh: 1.6; } @media (hover: hover) { .b:hover { top: 1px; } }'), []);
});

for (const [css, reason] of [
  ['.a { margin-left: 1px; }', /a\.css:1: \.a margin-left names a side/],
  ['.a { right: 0; }', /names a side/],
  ['.a { border-top-left-radius: 1px; }', /names a side/],
  ['.a { text-align: left; }', /use start or end/],
  ['.a { transform-origin: left top; }', /use start or end/],
  ['.a { background: linear-gradient(to right, red, blue); }', /points to a side/],
  ['.a { padding: 0 1px 0 2px; }', /differs between left and right/],
  ['.a { margin: 0 calc(1px + 2px) 0 2px !important; }', /differs between left and right/],
  ['.a { border-radius: 4px 4px 0 4px; }', /differs between left and right/],
  ['.a { border-radius: 4px 0; }', /differs between left and right/],
  ['.a { transform: translateX(-24%); }', /not multiplied/],
  ['.a { transform: scale(2) translate(calc(1px + 2px), 0); }', /not multiplied/],
  ['@keyframes b { 50% { transform: translate3d(1px, 0, 0); } } .a { top: 0; }', /@keyframes b transform/],
  ['.a { font-size: 14px; }', /fixes the size of text/],
  ['.a { font-size: var(--big); } .b { --big: 22px; }', /\.b --big fixes the size of text/],
  ['.a { padding-top: env(safe-area-inset-top); }', /asks the browser/],
  ['.a { background: url("https://example.invalid/a.png"); }', /another host/],
  ['@font-face { font-family: x; } .a { top: 0; }', /loads a font/],
  ['@media (max-width: 759px) { .a { top: 0; } }', /asks the browser/],
  ['@media (prefers-reduced-motion: reduce) { .a { top: 0; } }', /asks the browser/],
  ['.a { top: 0; ', /Unclosed block/],
  ['.shut { top: 0; } .eyes.shut { top: 1px; }', /\.shut is a part of its own and a state/],
]) {
  test(`finds ${css}`, () => assert.match(check(css).join('\n'), reason));
}

test('finds sides in the styles of components', () => {
  assert.match(check(GOOD, 'const A = () => <i style={{ marginLeft: 3 }} />;').join(), /a\.tsx:1: margin-left names a side/);
  assert.match(check(GOOD, "const A = () => <i style={wide ? { 'paddingRight': 3 } : {}} />;").join(), /padding-right names a side/);
  assert.match(check(GOOD, 'box.style.left = `${x}px`;').join(), /left names a side/);
  assert.match(check(GOOD, 'box.style.transform = `translate(${x}px, 0)`;').join(), /not multiplied/);
  assert.deepEqual(check(GOOD, 'const at = { left: 1 }; const A = () => <i style={{ insetInlineStart: 3 }} />;'), []);
});

test('an exception covers one property of one rule, and must be used', () => {
  assert.deepEqual(check('.a { left: 0; }', COMPONENT, { 'a.css .a left': 'reason' }), []);
  assert.match(check('.a { left: 0; right: 0; }', COMPONENT, { 'a.css .a left': 'reason' }).join(), /right names a side/);
  assert.match(check(GOOD, COMPONENT, { 'a.css .a left': 'reason' }).join(), /is unused/);
});

test('fails when there is nothing to check', () => {
  assert.deepEqual(checkStyles({ styles: [], scripts: [] }, {}).failures,
    ['no declaration was found', 'no class name was found', 'no component was found']);
});

test('a name is a part only when it stands alone', () => {
  assert.deepEqual(clashes(['.row', '.row.fresh', '.fresh .l1']), []);
  assert.deepEqual(clashes(['.row', '.dot', '.row.dot']), ['dot']);
  assert.deepEqual(clashes(['.dot:hover', '.row.on.dot']), ['dot']);
});
