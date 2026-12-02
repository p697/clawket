import { expect, it } from 'vitest';
import { claudeNativeOrigin, codexNativeOrigin } from './native-origin.js';

it.each([
  ['Codex Desktop', 'desktop'], ['codex_cli_rs', 'cli'], ['codex-tui', 'cli'], ['codex_exec', 'cli'],
  ['codex_vscode', 'ide'], ['openclaw', 'openclaw'], ['clawket', undefined], ['', undefined], [42, undefined],
  ['x'.repeat(101), undefined],
])('labels Codex originator %s as %s', (originator, expected) => {
  expect(codexNativeOrigin(originator)).toBe(expected);
});

it.each([
  ['claude-desktop', 'desktop'], ['cli', 'cli'], ['claude-vscode', 'ide'], ['claude-jetbrains', 'ide'],
  ['sdk-ts', undefined], ['sdk-py', undefined], [undefined, undefined], ['claude-desktop-extra'.repeat(10), undefined],
])('labels Claude entrypoint %s as %s', (entrypoint, expected) => {
  expect(claudeNativeOrigin(entrypoint)).toBe(expected);
});
