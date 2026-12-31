import fs from 'node:fs';
import path from 'node:path';
import { newerVersion } from '../../features/app-updates/bridge-release';
import { SUPPORTED_LOCALES } from '../../i18n/supported-locales';
import {
  agentName, ASSISTANTS, buildPairingCommand, buildPairingMessage, isAssistant, OTHER_AGENTS, PAIRING_CLI_VERSION, pairingCliVersion,
} from './model';

const t = (key: string, options: { command?: string } = {}) => key.replace('{{command}}', options.command ?? '');

it('offers every pairable Agent once, assistants first', () => {
  expect(ASSISTANTS).toEqual(['openclaw', 'hermes']);
  expect(new Set([...ASSISTANTS, ...OTHER_AGENTS]).size).toBe(7);
  expect(OTHER_AGENTS.some(isAssistant)).toBe(false);
  expect(OTHER_AGENTS.map((kind) => agentName(kind, t as never))).toEqual(['Codex', 'Claude Code', 'Pi', 'DeepSeek Harness', 'Local model']);
});

it('pins an exact release this repository has already reached', () => {
  expect(PAIRING_CLI_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  const bridge = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../bridge-cli/package.json'), 'utf8')) as { version: string };
  expect(newerVersion(PAIRING_CLI_VERSION, bridge.version)).toBe(false);
  expect(pairingCliVersion()).toBe(PAIRING_CLI_VERSION);
  expect(pairingCliVersion('0.0.1')).toBe(PAIRING_CLI_VERSION);
  expect(pairingCliVersion('99.1.0')).toBe('99.1.0');
});

it('builds a command that selects the Agent and never waits for an answer', () => {
  const base = `npx -y @p697/clawket@${PAIRING_CLI_VERSION} pair`;
  expect(buildPairingCommand('openclaw')).toBe(`${base} --backend openclaw`);
  expect(buildPairingCommand('hermes', { preview: true })).toBe(`${base} --preview --backend hermes`);
  expect(buildPairingCommand('pi', { preview: true })).toBe(`${base} --backend pi`);
  expect(buildPairingCommand('local-model', { preview: true, engine: 'ollama' }))
    .toBe(`${base} --backend local-model --engine ollama --base-url http://127.0.0.1:11434`);
  expect(buildPairingCommand('codex', { version: '9.9.9' })).toBe('npx -y @p697/clawket@9.9.9 pair --backend codex');
});

it.each(SUPPORTED_LOCALES)('keeps the command on its own line in the $code message', ({ code }) => {
  const catalog: Record<string, string> = require(`../../i18n/locales/${code}/config.json`);
  const message = buildPairingMessage((key, { command }) => catalog[key].replace('{{command}}', command), 'npx x');
  expect(message.split('\n\n')).toHaveLength(3);
  expect(message.split('\n\n')[1]).toBe('npx x');
});
