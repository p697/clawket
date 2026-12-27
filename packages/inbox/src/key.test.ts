import { describe, expect, it } from 'vitest';
import {
  connectionSource,
  innerKey,
  isSourceId,
  itemKey,
  linkSource,
  scopedId,
  sourceOfEcho,
  splitInner,
  splitKey,
  splitScoped,
} from './key';

const SESSIONS = [
  '0199f3aa-1c2d-7000-8000-000000000001',
  'agent:main:slack:channel:C1',
  'native:/work/some project/a.jsonl',
  'a/b/c',
  ':',
  '/',
  ' ',
  '对话:一/二',
];

describe('conversation keys', () => {
  it('binds a new message to its chosen seat until the conversation is known', () => {
    const create = { agent: 'desk/codex' };
    expect(sourceOfEcho({ create })).toBe('desk');
    expect(sourceOfEcho({ key: 'other/codex:a/b', create })).toBe('other');
    expect(sourceOfEcho({ key: 'bad', create })).toBeUndefined();
    expect(sourceOfEcho({})).toBeUndefined();
  });
  it.each(SESSIONS)('keeps the session %j byte for byte', (session) => {
    const inner = innerKey('claude-code', session);
    expect(splitInner(inner)).toEqual({ agent: 'claude-code', session });
    expect(splitKey(itemKey('here', inner))).toEqual({
      source: 'here',
      inner,
      agent: 'claude-code',
      session,
    });
  });

  it('accepts an Agent this client does not know', () => {
    expect(splitKey('l0123456789abcdef/new-agent-2:x')).toMatchObject({ agent: 'new-agent-2', session: 'x' });
  });

  it.each([
    ['', 'x'],
    ['codex', ''],
    ['Codex', 'x'],
    ['2codex', 'x'],
    ['co dex', 'x'],
    ['codex/a', 'x'],
    ['a'.repeat(41), 'x'],
  ])('refuses to build from agent %j and session %j', (agent, session) => {
    expect(() => innerKey(agent, session)).toThrow(TypeError);
  });

  it.each(['', 'codex', 'codex:', ':x', 'Codex:x', 'here/codex:x'])('has no inner parts in %j', (key) => {
    expect(splitInner(key)).toBeUndefined();
  });

  it.each([
    '',
    'codex:x',
    '/codex:x',
    'here/',
    'here/codex',
    'here/codex:',
    'HERE/codex:x',
    'here/ :x',
    'codex:a/b',
  ])('has no page parts in %j', (key) => {
    expect(splitKey(key)).toBeUndefined();
  });

  it('refuses a second prefix', () => {
    expect(() => itemKey('here', itemKey('here', 'codex:x'))).toThrow(TypeError);
    expect(() => itemKey('', 'codex:x')).toThrow(TypeError);
  });
});

describe('source ids', () => {
  const digest = Uint8Array.from({ length: 32 }, (_, index) => index);

  it('takes the first 16 hex digits of a digest', () => {
    expect(linkSource(digest)).toBe('l0001020304050607');
    expect(connectionSource(digest)).toBe('c0001020304050607');
    expect([linkSource(digest), connectionSource(digest), 'here'].every(isSourceId)).toBe(true);
  });

  it('refuses anything but a SHA-256 digest', () => {
    expect(() => linkSource(digest.subarray(0, 31))).toThrow(TypeError);
    expect(() => connectionSource(new Uint8Array())).toThrow(TypeError);
  });

  it.each(['', 'connection_abc', 'a/b', 'A', 'a\n', 'a'.repeat(25)])('does not take %j', (value) => {
    expect(isSourceId(value)).toBe(false);
  });
});

describe('other ids of a source', () => {
  it.each(['project-1', '/work/app', 'a:b/c'])('keeps %j', (id) => {
    expect(splitScoped(scopedId('c0001020304050607', id))).toEqual({ source: 'c0001020304050607', id });
  });

  it('has no empty parts', () => {
    expect(() => scopedId('here', '')).toThrow(TypeError);
    expect(() => scopedId('No', 'x')).toThrow(TypeError);
    expect(['', 'x', '/x', 'here/', 'No/x'].map(splitScoped)).toEqual(Array(5).fill(undefined));
  });
});
