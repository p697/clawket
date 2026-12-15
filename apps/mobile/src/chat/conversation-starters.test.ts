import zh from '../i18n/locales/zh-Hans/chat.json';
import { canFillStarter, conversationStarters } from './conversation-starters';

const empty = { text: '', hasAttachments: false, pendingDelivery: false };

describe('conversation starters', () => {
  it('uses one translated hint and two ordinary prompts on both clients', () => {
    const t = jest.fn((key: string) => zh[key as keyof typeof zh]);
    expect(conversationStarters(t)).toEqual({
      hint: '选一句放进输入框，编辑后再发送。',
      messages: ['你能帮我做什么？', '帮我整理一个计划'],
    });
    expect(t).toHaveBeenCalledTimes(3);
    expect(t.mock.calls.every(call => call[0] in zh)).toBe(true);
  });

  it('admits only a completely empty draft without a pending delivery', () => {
    expect(canFillStarter(empty)).toBe(true);
    for (const draft of [{ text: 'mine' }, { text: ' ' }, { hasAttachments: true }, { pendingDelivery: true }]) {
      expect(canFillStarter({ ...empty, ...draft })).toBe(false);
    }
  });
});
