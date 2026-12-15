import { useEffect, useState } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import type { UiMessage } from '../../types/chat';
import { useQuotedReply } from './useQuotedReply';

const reply: UiMessage = { id: 'a', role: 'assistant', text: '午后有雨。\n明早晴。' };

function setup(initial = '带伞吗？', skill = '', scope?: string) {
  const focus = jest.fn();
  const isCurrent = jest.fn(() => true);
  const owner = {};
  const editor = renderHook(({ owner, enabled }: { owner: object; enabled: boolean }) => {
    const [input, setInput] = useState(skill + initial);
    return { input, setInput, ...useQuotedReply({ owner, input, skill, enabled, focus, isCurrent, setInput, draftScope: enabled ? scope : undefined }) };
  }, { initialProps: { owner, enabled: true } });
  return { ...editor, focus, isCurrent, owner };
}

it('places only the selection after the skill and keeps the note editable', () => {
  const { result, focus } = setup('带伞吗？', '/weather ');
  act(() => result.current.insert?.(reply, '午后有雨。'));
  expect(result.current.input).toBe('/weather > 午后有雨。\n\n带伞吗？');
  expect(result.current.note).toBe('带伞吗？');
  expect(result.current.insert).toBeUndefined();
  expect(focus).toHaveBeenCalledTimes(1);
  act(() => result.current.write(''));
  expect(result.current.quote).toBe('午后有雨。');
  expect(result.current.input).toBe('/weather > 午后有雨。\n\n');
  act(() => result.current.write('还是明天？'));
  act(() => result.current.remove());
  expect(result.current.input).toBe('/weather 还是明天？');
  expect(result.current.quote).toBeUndefined();
});

it('edits the real block in place and never collapses unrelated Markdown', () => {
  const { result } = setup('> 手写\n\n');
  expect(result.current.quote).toBeUndefined();
  act(() => result.current.insert?.(reply));
  expect(result.current.body).toBe('> 午后有雨。\n> 明早晴。\n\n> 手写\n\n');
  act(() => result.current.edit());
  expect(result.current.note).toBe(result.current.input);
  expect(result.current.quote).toBeUndefined();
});

it('restores only a known chip in the same chat, with the same skill, without modifying the draft', () => {
  const first = setup('', '/weather ', 'day');
  act(() => first.result.current.insert?.(reply));
  const raw = first.result.current.body;
  first.unmount();
  const elsewhere = setup(raw, '/weather ', 'night');
  expect(elsewhere.result.current.quote).toBeUndefined();
  elsewhere.unmount();
  const again = setup(raw, '/weather ', 'day');
  expect(again.result.current.quote).toBe(reply.text);
  expect(again.result.current.input).toBe('/weather ' + raw);
  expect(again.result.current.note).toBe('');
  expect(again.focus).not.toHaveBeenCalled();
  act(() => again.result.current.edit());
  again.unmount();
  const edited = setup(raw, '/weather ', 'day');
  expect(edited.result.current.note).toBe(raw);
  expect(edited.result.current.quote).toBeUndefined();
});

it.each(['', '> 新草稿\n\n', '> 午后有雨。\n> 明早晴。\n\n其他问题'])(
  'does not fold an edited draft or a later paste after restoring %p', initial => {
    const first = setup('带伞吗？', '', 'changed');
    act(() => first.result.current.insert?.(reply));
    const raw = first.result.current.input;
    first.unmount();
    const next = setup(initial, '', 'changed');
    expect(next.result.current.quote).toBeUndefined();
    act(() => next.result.current.setInput(raw));
    expect(next.result.current.quote).toBeUndefined();
  },
);

it('waits for the saved draft and preserves its question when leaving and returning', () => {
  const first = setup('稍后呢？', '', 'loading');
  act(() => first.result.current.insert?.(reply, '明早晴。'));
  const raw = first.result.current.input;
  first.rerender({ owner: {}, enabled: false });
  expect(first.result.current.quote).toBeUndefined();
  act(() => first.result.current.setInput(''));
  act(() => first.result.current.setInput(raw));
  first.rerender({ owner: {}, enabled: true });
  expect(first.result.current.quote).toBe('明早晴。');
  expect(first.result.current.note).toBe('稍后呢？');
  act(() => first.result.current.remove());
  expect(first.result.current.input).toBe('稍后呢？');
});

it('clears all text on submission, even if a skill or quote was displayed separately', () => {
  const { result } = setup('', '/weather ');
  act(() => result.current.insert?.(reply));
  expect(result.current.quote).toBeDefined();
  act(() => result.current.clear());
  expect(result.current.input).toBe('');
  expect(result.current.note).toBe('');
  expect(result.current.quote).toBeUndefined();
});

it('uses the latest text and ignores a second handoff from the same overlay', () => {
  const { result, focus } = setup();
  const insert = result.current.insert!;
  act(() => result.current.setInput('换一天？'));
  act(() => { insert(reply, '明早晴。'); insert(reply, '午后有雨。'); });
  expect(result.current.input).toBe('> 明早晴。\n\n换一天？');
  expect(focus).toHaveBeenCalledTimes(1);
});

it('ignores a stale overlay after navigation, revoked access, disconnection or unmount', () => {
  const { result, owner, rerender, focus, isCurrent, unmount } = setup();
  const insert = result.current.insert!;
  isCurrent.mockReturnValue(false);
  act(() => insert(reply));
  isCurrent.mockReturnValue(true);
  rerender({ owner, enabled: false });
  expect(result.current.insert).toBeUndefined();
  act(() => insert(reply));
  rerender({ owner: {}, enabled: true });
  act(() => insert(reply));
  expect(result.current.input).toBe('带伞吗？');
  const latest = result.current.insert!;
  unmount();
  act(() => latest(reply));
  expect(focus).not.toHaveBeenCalled();
});

it('accepts one forwarded quote, preserving the target skill and restoring its note on removal', () => {
  const { result } = setup('已有追问', '/trip\n\n');
  const accept = result.current.accept!;
  act(() => {
    expect(accept({ text: '九点出发', attribution: '引用自 旅行' })).toBe(true);
    expect(accept({ text: '第二条' })).toBe(false);
  });
  expect(result.current.input).toBe('/trip\n\n引用自 旅行\n> 九点出发\n\n已有追问');
  expect(result.current.note).toBe('已有追问');
  expect(result.current.quote).toBe('引用自 旅行 · 九点出发');
  expect(result.current.accept).toBeUndefined();
  act(() => result.current.remove());
  expect(result.current.input).toBe('/trip\n\n已有追问');
});

it('protects a saved quote when another chat forwards during the initial restore effect', () => {
  const previous = setup('带伞吗？', '', 'handoff-preexisting');
  act(() => previous.result.current.insert?.(reply, '午后有雨。'));
  const input = previous.result.current.input;
  previous.unmount();
  const owner = {};
  const setInput = jest.fn(), focus = jest.fn();
  const forward = jest.fn();
  const { result } = renderHook(() => {
    const editor = useQuotedReply({ owner, input, skill: '', setInput, enabled: true, focus, draftScope: 'handoff-preexisting',
      isCurrent: () => true });
    useEffect(() => {
      if (editor.accept) forward(editor.accept({ text: '另一个问题' }));
    }, [editor.accept]);
    return editor;
  });
  expect(forward).toHaveBeenCalledWith(false);
  expect(setInput).not.toHaveBeenCalled();
  expect(focus).not.toHaveBeenCalled();
  expect(result.current.quote).toBe('午后有雨。');
  expect(result.current.note).toBe('带伞吗？');
});

it('skips empty selections, streaming, queued and tool output', () => {
  const { result, focus } = setup();
  act(() => {
    result.current.insert?.(reply, '  ');
    result.current.insert?.({ ...reply, streaming: true });
    result.current.insert?.({ ...reply, role: 'user', delivery: 'queued' });
    result.current.insert?.({ ...reply, toolName: 'search' });
    result.current.insert?.({ ...reply, role: 'tool' });
  });
  expect(result.current.input).toBe('带伞吗？');
  expect(focus).not.toHaveBeenCalled();
});
