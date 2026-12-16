import type { UiMessage } from '../types/chat';
import { conversationSource, conversationSourceNames, isFreeConversation, isMainConversation, projectSessionPreview } from './session-preview';

const body = (id: string, role: UiMessage['role'] = 'assistant'): UiMessage => ({ id, role, text: id });

describe('session preview policy', () => {
  it('keeps the useful source beside a draft without repeating the title or project', () => {
    const input = { agent: 'Kite', connection: 'Studio', showAgent: false };
    expect(conversationSource(input)).toBe('Studio');
    expect(conversationSource({ ...input, showAgent: true })).toBe('Kite · Studio');
    expect(conversationSource({ ...input, project: ' Park ' })).toBe('Park · Studio');
    expect(conversationSource({ ...input, project: 'Studio' })).toBe('Studio');
    expect(conversationSource({ ...input, connection: '' })).toBe('Kite');
    expect(conversationSourceNames({ ...input, project: 'Market · West' })).toEqual(['Market · West', 'Studio']);
    expect(conversationSourceNames({ ...input, project: 'Studio' })).toEqual(['Studio']);
  });

  it.each([
    ['agent:lucy:main', undefined, undefined, true],
    ['main', undefined, undefined, true],
    ['hermes-main-id', 'hermes-main-id', undefined, true],
    ['local-default', undefined, 'main', true],
    ['agent:lucy:slack:channel:one', undefined, 'channel', false],
    ['agent:lucy:cron:job', undefined, 'cron', false],
    ['hermes-session', 'hermes-main', 'direct', false],
    ['agent:lucy:main', undefined, 'direct', false],
  ])('classifies %s independently of backend', (sessionKey, mainSessionKey, kind, expected) => {
    expect(isMainConversation({ sessionKey, mainSessionKey, kind })).toBe(expected);
  });

  it('frees every conversation of a sessions-first Agent, those from the computer included', () => {
    // Owner decision 2026-11-30: Codex, Claude Code and Pi have no main conversation to fall back on.
    expect(isFreeConversation({ entryMode: 'sessions', sessionKey: 'codex:native:thread-1', kind: 'direct' })).toBe(true);
    expect(isFreeConversation({ entryMode: 'sessions', sessionKey: 'agent:lucy:cron:job', kind: 'cron' })).toBe(true);
    // Other Agents keep only their main conversation free.
    expect(isFreeConversation({ sessionKey: 'agent:lucy:main' })).toBe(true);
    expect(isFreeConversation({ sessionKey: 'agent:lucy:slack:channel:one', kind: 'channel' })).toBe(false);
    expect(isFreeConversation({ sessionKey: 'hermes-session', mainSessionKey: 'hermes-main', kind: 'direct' })).toBe(false);
  });

  it('exposes two latest bodies and pending approvals, never tool args or older content', () => {
    const approval: UiMessage = { ...body('approval', 'system'), text: '', approval: {
      id: 'a', command: 'pwd', expiresAtMs: 100, status: 'pending',
    } };
    const tool = { ...body('tool', 'tool'), toolArgs: 'secret' };
    const result = projectSessionPreview('one', [tool, body('reply'), approval, body('question', 'user'), body('old')], null, false);
    expect(result.messages.map((m) => m.id)).toEqual(['approval', 'reply', 'question']);
    expect(result.hasHiddenHistory).toBe(true);
  });

  it('does not invent locked history when all two messages fit', () => {
    expect(projectSessionPreview('one', [body('reply'), body('question')], null, false).hasHiddenHistory).toBe(false);
    expect(projectSessionPreview('one', [body('reply')], null, true).hasHiddenHistory).toBe(true);
  });

  it('preserves the reading window during streaming, new messages and reconciliation', () => {
    const initial = projectSessionPreview('one', [body('reply'), body('question')], null, false);
    const next = projectSessionPreview('one', [body('new'), { ...body('reply'), text: 'updated' }, body('question')], initial.snapshot, false);
    expect(next.messages.map((m) => m.id)).toEqual(['reply', 'question']);
    expect(next.messages[0].text).toBe('updated');
    expect(projectSessionPreview('one', [], next.snapshot, true).messages).toEqual(next.messages);
    expect(projectSessionPreview('two', [body('other')], next.snapshot, false).messages).toEqual([body('other')]);
  });

  it('starts previewing after an initially empty session receives its first reply', () => {
    const empty = projectSessionPreview('one', [], null, false);
    expect(projectSessionPreview('one', [body('hello')], empty.snapshot, false).messages).toEqual([body('hello')]);
  });
});
