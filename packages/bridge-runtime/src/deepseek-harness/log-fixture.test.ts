import { expect, it } from 'vitest';

/** One finished turn as dsh 0.2.2-rc.5 writes it: prompt, runtime context, tool call, reply. */
export const sampleEvents = [
  { type: 'permission/preset', seq: 0, time: 10, data: { preset: 'workspace-write' } },
  { type: 'turn/start', seq: 1, time: 100, data: { turn: 1 } },
  { type: 'user/message', seq: 2, time: 100, data: { content: [{ type: 'text', text: '列出文件' }], source: { kind: 'user' }, role: 'user', id: 'u1' } },
  { type: 'user/message', seq: 3, time: 100, data: { content: [{ type: 'text', text: '<system-reminder>cwd</system-reminder>' }], source: { kind: 'runtime-context' }, role: 'user', id: 'u2' } },
  { type: 'session/title', seq: 4, time: 101, data: { title: '列出文件', source: { kind: 'fallback' } } },
  { type: 'assistant/message', seq: 5, time: 200, data: { message: { role: 'assistant', id: 'a1', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-flash' },
    content: [{ type: 'reasoning', text: 'think' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"ls"}' }] },
    usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 50, cacheWriteTokens: 0, totalTokens: 160 } } },
  { type: 'tool/result', seq: 6, time: 250, data: { message: { role: 'tool', toolCallId: 'c1', content: [{ type: 'text', text: 'README.md' }], isError: false } } },
  { type: 'tool/result', seq: 7, time: 251, data: { message: { role: 'tool', toolCallId: 'unknown', content: [{ type: 'text', text: 'orphan' }], isError: false } } },
  { type: 'assistant/message', seq: 8, time: 300, data: { message: { role: 'assistant', id: 'a2', source: { kind: 'model', provider: 'deepseek-official', model: 'deepseek-v4-pro' },
    content: [{ type: 'text', text: '只有 README.md' }] }, usage: { inputTokens: 5, outputTokens: 7, cacheReadTokens: 150, cacheWriteTokens: 0 } } },
  { type: 'turn/end', seq: 9, time: 301, data: { turn: 1, reason: { kind: 'completed' } } },
];

it('fixture covers a complete turn', () => { expect(sampleEvents.at(-1)?.type).toBe('turn/end'); });
