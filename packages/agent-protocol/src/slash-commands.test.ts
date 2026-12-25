import { describe, expect, it } from 'vitest';
import {
  CAPABILITY_MATRIX,
  resolveCapabilities,
  slashCommandRoute,
  unsentSlashCommand,
  type BackendKind,
  type SlashCommandRoute,
} from './index';

const BACKENDS = Object.keys(CAPABILITY_MATRIX) as BackendKind[];
const route = (text: string, backend: BackendKind) => slashCommandRoute(text, backend, resolveCapabilities(backend));

describe('slash command routing', () => {
  const expected: Record<BackendKind, Record<string, SlashCommandRoute>> = {
    openclaw: { think: 'command', reasoning: 'command', fast: 'command', model: 'command', elevated: 'command', verbose: 'command', status: 'command', restart: 'command' },
    hermes: { think: 'command', reasoning: 'command', fast: 'command', model: 'command', elevated: 'unsupported', verbose: 'unsupported', status: 'unsupported', restart: 'unsupported' },
    codex: { think: 'setting', reasoning: 'setting', fast: 'setting', model: 'setting', elevated: 'unsupported', verbose: 'unsupported', status: 'unsupported', restart: 'unsupported' },
    'claude-code': { think: 'unsupported', reasoning: 'unsupported', fast: 'unsupported', model: 'setting', elevated: 'unsupported', verbose: 'unsupported', status: 'text', restart: 'text', compact: 'command', context: 'command', usage: 'command' },
    pi: { think: 'setting', reasoning: 'setting', fast: 'unsupported', model: 'setting', elevated: 'unsupported', verbose: 'unsupported', status: 'text', restart: 'text' },
    'deepseek-harness': { think: 'setting', reasoning: 'setting', fast: 'unsupported', model: 'setting', elevated: 'unsupported', verbose: 'unsupported', status: 'text', restart: 'text' },
    'local-model': { think: 'unsupported', reasoning: 'unsupported', fast: 'unsupported', model: 'setting', elevated: 'unsupported', verbose: 'unsupported', status: 'unsupported', restart: 'unsupported' },
  };

  it('covers every backend', () => {
    expect(Object.keys(expected).sort()).toEqual([...BACKENDS].sort());
    expect(BACKENDS.length).toBeGreaterThan(0);
  });

  it.each(BACKENDS)('decides each command on %s, with and without a value', (backend) => {
    for (const [name, want] of Object.entries(expected[backend])) {
      for (const text of [`/${name}`, `/${name} high`, `  /${name.toUpperCase()}\nhigh`]) {
        expect([text, route(text, backend)]).toEqual([text, want]);
      }
    }
  });

  // The Hermes Bridge reads only `/fast` with a colon; the model would get the others as a message.
  it.each([
    ['openclaw', { think: 'command', reasoning: 'command', fast: 'command', model: 'command', status: 'command' }],
    ['hermes', { think: 'setting', reasoning: 'setting', fast: 'command', model: 'setting', status: 'unsupported' }],
    ['codex', { think: 'setting', fast: 'setting', status: 'unsupported' }],
    ['claude-code', { think: 'unsupported', model: 'setting', compact: 'text', status: 'text' }],
    ['local-model', { think: 'unsupported', model: 'setting', status: 'unsupported' }],
  ] as const)('decides the colon spelling on %s', (backend, commands) => {
    for (const [name, want] of Object.entries(commands)) {
      for (const text of [`/${name}:high`, `/${name}: high`, `/${name}:`]) {
        expect([text, route(text, backend)]).toEqual([text, want]);
      }
    }
  });

  it.each(BACKENDS)('sends everything else as typed on %s', (backend) => {
    for (const text of ['', 'think', 'please /think', '/', '//think', '/usr/bin/think', '/think/notes.md', '/think.', '/review', '/skill:think', '/security-review now', '/思考']) {
      expect([text, route(text, backend)]).toEqual([text, 'text']);
    }
  });

  it('follows what the connected computer reports', () => {
    const older = resolveCapabilities('codex', { fastMode: false });
    expect(slashCommandRoute('/fast', 'codex', older)).toBe('unsupported');
    expect(slashCommandRoute('/think', 'codex', older)).toBe('setting');
  });

  it('names a command only when it must not be sent', () => {
    const unsent = (text: string, backend: BackendKind) => unsentSlashCommand(text, backend, resolveCapabilities(backend));
    expect(unsent(' /Think:high', 'claude-code')).toBe('/think');
    expect(unsent('/think high', 'codex')).toBe('/think');
    expect(unsent('/think high', 'hermes')).toBeUndefined();
    expect(unsent('/think:high', 'hermes')).toBe('/think');
    expect(unsent('/fast:', 'hermes')).toBeUndefined();
    expect(unsent('/compact', 'claude-code')).toBeUndefined();
    expect(unsent('/usr/bin', 'claude-code')).toBeUndefined();
  });
});
