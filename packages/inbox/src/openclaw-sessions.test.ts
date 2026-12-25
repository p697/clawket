import { describe, expect, it } from 'vitest';
import { viaOf } from './message-attribution';
import { inferOpenClawAgentId, inferOpenClawSessionKind, readOpenClawSessionThinking, resolveCronRunSessionKey } from './openclaw-sessions';

describe('conversations of an OpenClaw Gateway', () => {
  it('tells what kind a conversation is, whose, and which job a run belongs to', () => {
    const rows = [
      { key: 'agent:main:main' }, { key: 'agent:writer:cron:job-1:run:abc' }, { key: 'agent:main:subagent:1' },
      { key: 'agent:main:slack:channel:c1', channel: 'slack' }, { key: 'agent:main:dashboard:1', kind: 'direct' }, { key: 'agent:main:hook:1' },
    ];
    expect(rows.map(inferOpenClawSessionKind)).toEqual(['main', 'cron', 'subagent', 'channel', 'direct', 'other']);
    expect(rows.slice(0, 2).map(({ key }) => inferOpenClawAgentId(key))).toEqual(['main', 'writer']);
    expect(rows.slice(0, 2).map(({ key }) => resolveCronRunSessionKey(key))).toEqual(['agent:main:main', 'agent:writer:cron:job-1']);
  });

  it('reads the thinking levels a session offers, in our order, and none of an older Gateway', () => {
    expect(readOpenClawSessionThinking({ thinkingLevels: [{ id: 'high' }, { id: 'off' }, { id: 'turbo' }], effectiveThinkingLevel: 'high' }))
      .toEqual({ thinkingLevels: ['off', 'high'], thinkingLevel: 'high' });
    expect(readOpenClawSessionThinking({ thinkingLevel: 'high' })).toEqual({});
  });

  it('names a channel, in the language of the reader where the name depends on it', () => {
    expect([viaOf('openclaw-weixin'), viaOf('imessage'), viaOf('zulip'), viaOf('constructor'), viaOf(' ')]).toEqual([
      { id: 'weixin', name: { say: 'name.channel.wechat' } }, { id: 'imessage', name: 'iMessage' },
      { id: 'zulip', name: 'Zulip' }, { id: 'constructor', name: 'Constructor' }, undefined,
    ]);
  });
});
