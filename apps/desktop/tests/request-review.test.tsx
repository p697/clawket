// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Failure } from '../src/client';
import { Conversation } from '../src/conversation';
import { identity, type Agent, type Thread } from '../src/model';
import { Drafts } from '../src/outbox';

const thread: Thread = {
  id: 'codex', key: 'entry', title: '周五排期', mode: 'send', updated: 1, active: true, preview: '', attention: 'approval',
};
const agent: Agent = {
  id: 'codex', backend: 'codex', label: 'Codex', connected: true, installed: true,
  sessions: [thread], projects: [], images: false, create: true,
};
const history = (id: string) => ({
  messages: [], questions: [], approvals: [{ kind: 'exec', id, command: id }], partial: false,
});

it.each([
  ['request_ended', '原请求已失效'],
  ['unavailable', '上次操作未确认'],
])('reads after %s without deciding the replacement or editing the draft', async (code, message) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const drafts = new Drafts();
  drafts.set(identity(thread), { text: '等负责人回复再通知。' });
  let finish!: () => void;
  const api = vi.fn().mockResolvedValueOnce(history('original'))
    .mockRejectedValueOnce(new Failure(403, code))
    .mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(history('replacement')); }));
  const render = (tick: number): void => root.render(
    <Conversation
      api={api} agent={agent} thread={thread} pinned={false} local write machine="电脑" offline={false}
      tick={tick} refresh={async () => render(tick + 1)} back={vi.fn()} forward={vi.fn()}
      drafts={drafts} scrolls={new Map()} previewReply={vi.fn()} reveal={false} revealed={vi.fn()}
      fileSource="Codex" indexFiles={vi.fn()} read={vi.fn()}
    />,
  );
  const approve = () => document.querySelector<HTMLButtonElement>('.request button.primary')!;
  try {
    await act(async () => render(1));
    await act(async () => approve().click());
    expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(approve().matches(':disabled')).toBe(true);
    await act(async () => finish());
    expect(approve().matches(':disabled')).toBe(false);
    expect(document.querySelector('.request')?.textContent).toContain('replacement');
    expect(api.mock.calls.map(([op]) => op)).toEqual(['history', 'approve', 'history']);
    expect(api.mock.calls[1][1]).toMatchObject({ ref: 'original', key: thread.key, decision: 'allow-once' });
    expect(document.querySelector('textarea')?.value).toBe('等负责人回复再通知。');
  } finally {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});
