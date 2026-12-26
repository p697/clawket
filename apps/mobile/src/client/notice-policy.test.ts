import type { Access } from '@clawket/inbox';
import { noticeKeys, registration } from './notice-policy';

const link = { id: 'labc123', room: 'computer', name: 'Computer', pub: '', key: '', invited: 'https://first.example', relay: 'https://relay.example', near: [] };
const pair = { key: 'test', kid: 'example' };
const free: Access = { full: false, canAdd: false, rules: [
  { source: 'other', agent: 'codex', level: 'open' },
  { source: link.id, agent: 'openclaw', level: 'preview' },
  { source: link.id, agent: 'hermes', level: 'open', keys: ['one-only'] },
] };

test('registers no notifications until permissions are known and a complete Agent is available', () => {
  for (const access of [free, { ...free, loading: true as const, full: true }]) {
    expect(registration(access, link, 'en', 'token', 'ios', 'sandbox', pair)).toEqual({ on: false });
  }
  const access: Access = { ...free, rules: [...free.rules, { source: link.id, agent: 'claude-code', level: 'open' }] };
  expect(registration(access, link, 'en', 'token', 'ios', 'sandbox', pair)).toMatchObject({
    on: true, platform: 'ios', agents: ['claude-code'], env: 'sandbox', need: true, done: true, ...pair,
  });
  const android = registration({ ...free, full: true }, link, 'en', 'token', 'android', 'production', pair);
  expect(android).toMatchObject({ body: true });
  expect(registration(access, link, 'en', 'token', 'ios', 'production', pair, false))
    .toMatchObject({ on: true, body: false, agents: ['claude-code'] });
  expect(android).not.toHaveProperty('env');
  expect(android).not.toHaveProperty('agents');
});

test('clears only known linked rooms and keeps opaque session keys intact', () => {
  expect(noticeKeys([link], ['invalid', 'missing/openclaw:same', 'labc123/hermes:agent:a/b'])).toEqual([
    { room: 'computer', key: 'hermes:agent:a/b' },
  ]);
});
