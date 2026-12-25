import { describe, expect, it } from 'vitest';
import { isHermesSubAgent, isOpenClawSubAgent } from './sub-agent';

const MAIN = 'agent:main:main';

describe('what is work of an Agent, and no conversation of a person', () => {
  it('is told by a Gateway of OpenClaw with the key or with who started it, never with a parent', () => {
    const rows: Array<[string, Parameters<typeof isOpenClawSubAgent>[0] & { parentSessionKey?: string }, boolean]> = [
      ['the main conversation', { key: MAIN }, false],
      ['a new conversation, since 2026.10', { key: 'agent:main:dashboard:1', parentSessionKey: MAIN }, false],
      ['a new conversation of an older Gateway', { key: 'agent:main:dashboard:2' }, false],
      ['a copy of a conversation', { key: 'agent:main:dashboard:3', parentSessionKey: 'agent:main:dashboard:1' }, false],
      ['a thread of a channel', { key: 'agent:main:slack:channel:c1:thread:7', parentSessionKey: 'agent:main:slack:channel:c1' }, false],
      ['a conversation its Agent opened for the user', { key: 'agent:main:dashboard:4', parentSessionKey: MAIN, spawnedBy: MAIN }, false],
      ['a sub-agent', { key: 'agent:main:subagent:1', parentSessionKey: MAIN, spawnedBy: MAIN }, true],
      ['a sub-agent of a Gateway that does not say who started it', { key: 'agent:main:subagent:2' }, true],
      ['a sub-agent of a sub-agent', { key: 'agent:main:subagent:1:subagent:3', spawnedBy: 'agent:main:subagent:1' }, true],
      ['another program an Agent runs', { key: 'agent:codex:acp:1', parentSessionKey: MAIN, spawnedBy: MAIN }, true],
      ['the same, put into a group by the user', { key: 'agent:codex:acp:2', spawnedBy: MAIN, category: 'Trips' }, false],
      ['another program bound to a chat', { key: 'agent:codex:acp:binding:discord:1' }, false],
      ['a key with the word in a name', { key: 'agent:main:dashboard:my-subagent:notes' }, false],
      ['one started by nobody', { key: 'agent:main:hook:1', spawnedBy: ' ' }, false],
    ];
    expect(rows.map(([name, row]) => [name, isOpenClawSubAgent(row)])).toEqual(rows.map(([name, , expected]) => [name, expected]));
    console.info(`${rows.length} kinds of OpenClaw sessions told apart`);
  });

  it('is told by Hermes with where the session comes from', () => {
    expect(['subagent', 'telegram', 'cli', 'api_server', undefined].map((channel) => isHermesSubAgent({ channel })))
      .toEqual([true, false, false, false, false]);
  });
});
