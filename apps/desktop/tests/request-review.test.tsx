// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { Failure } from '../src/client';
import { Conversation } from '../src/conversation';
import { identity, type Agent, type Thread } from '../src/model';
import { Drafts } from '../src/outbox';
import { ApprovalCard, Question } from '../src/questions';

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

it.each(['', '第一天去湖边。'])('identifies the active stop, preserves drafts and ignores late acknowledgements (partial %s)', async (text) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('CSS', { supports: () => true });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = createRoot(document.body.appendChild(document.createElement('div')));
  const drafts = new Drafts();
  drafts.set(identity(thread), { text: '只安排一天。' });
  let runId = 'one', tick = 0;
  const requests: Array<{ id: string; ack: () => void; reject: () => void }> = [];
  const api = vi.fn().mockImplementation((op: string, target: { runId: string }) => {
    if (op === 'abort') return new Promise<void>((ack, reject) =>
      requests.push({ id: target.runId, ack, reject: () => reject(new Error('timeout')) }));
    return Promise.resolve({ ...history('unused'), approvals: [], run: { runId, text, stoppable: true } });
  });
  const show = (local = true, write = true, mode: Thread['mode'] = 'send'): void => root.render(
    <Conversation
      api={api} agent={agent} thread={{ ...thread, attention: undefined, mode }} pinned={false}
      local={local} write={write} machine="电脑" offline={false} tick={++tick} refresh={async () => show()}
      back={vi.fn()} forward={vi.fn()} drafts={drafts} scrolls={new Map()} previewReply={vi.fn()}
      reveal={false} revealed={vi.fn()} fileSource="Codex" indexFiles={vi.fn()} read={vi.fn()}
    />,
  );
  const button = () => document.querySelector<HTMLButtonElement>('.send.stop')!;
  try {
    await act(async () => show());
    await act(async () => button().click());
    expect(button().disabled).toBe(true);
    expect(document.body.textContent).toContain('正在请求停止…');
    await act(async () => requests[0].ack());
    expect(document.body.textContent).toContain('已请求停止');
    expect(button().getAttribute('aria-label')).toBe('再次请求停止');
    await act(async () => button().click());
    runId = 'two';
    await act(async () => show());
    expect(button().getAttribute('aria-label')).toBe('停止当前任务');
    await act(async () => button().click());
    await act(async () => requests[1].ack());
    expect(button().disabled).toBe(true);
    expect(document.body.textContent).not.toContain('已请求停止');
    await act(async () => requests[2].reject());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain('未能停止任务');
    expect(button().disabled).toBe(false);
    expect(requests.map((request) => request.id)).toEqual(['one', 'one', 'two']);
    expect(document.querySelector('textarea')?.value).toBe('只安排一天。');
    await act(async () => show(false, true));
    expect(button()).toBeNull();
    await act(async () => show(false, false));
    expect(button()).toBeNull();
    await act(async () => show(true, true, 'queue'));
    expect(button()).toBeNull();
    await act(async () => show(true, true, 'watch'));
    expect(button()).toBeNull();
    expect(api.mock.calls.every(([op]) => op === 'abort' || op === 'history')).toBe(true);
  } finally {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});

it('groups equally weighted one-time decisions with their own request, separate from an ordinary answer', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const decide = vi.fn();
  const item = { kind: 'exec' as const, id: 'a', command: '整理名单', expiresAtMs: null };
  try {
    await act(async () => root.render(
      <>
        <ApprovalCard item={{ ...item, reason: '整理名单吗？', decisions: ['allow-always', 'allow-once', 'deny'] }} decide={decide} />
        <ApprovalCard item={{ ...item, id: 'b', decisions: ['deny'] }} decide={decide} />
        <ApprovalCard item={{ ...item, id: 'c', decisions: ['allow-once'] }} decide={decide} />
        <ApprovalCard item={{ ...item, id: 'd', decisions: ['allow-always'] }} decide={decide} />
        <Question q={{ id: 'e', kind: 'confirm', title: '改用中文吗？', expiresAtMs: null }} reply={vi.fn()} />
      </>,
    ));
    const groups = [...host.querySelectorAll('[role="group"]')];
    expect(groups.map((group) => [...group.querySelectorAll('button')].map((b) => b.textContent))).toEqual([
      ['拒绝', '允许一次'], ['拒绝'], ['允许一次'],
    ]);
    for (const group of groups) {
      expect(group.getAttribute('aria-labelledby')).toBe(group.closest('.request')?.querySelector('h3')?.id);
      expect(group.querySelector('.primary, :disabled, [autofocus]')).toBeNull();
    }
    expect(host.querySelector('.request button.primary')?.textContent).toBe('是');
    expect(decide).not.toHaveBeenCalled();
  } finally {
    act(() => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['request_ended', '原请求已失效', '允许一次', 'allow-once'],
  ['unavailable', '上次操作未确认', '允许一次', 'allow-once'],
  ['unavailable', '上次操作未确认', '拒绝', 'deny'],
])('reads after %s (%s, %s) without deciding the replacement or editing the draft', async (code, message, action, decision) => {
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
  const control = () => [...document.querySelectorAll<HTMLButtonElement>('.request button')]
    .find((button) => button.textContent === action)!;
  try {
    await act(async () => render(1));
    await act(async () => control().click());
    expect(document.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(control().matches(':disabled')).toBe(true);
    await act(async () => finish());
    expect(control().matches(':disabled')).toBe(false);
    expect(document.querySelector('.request')?.textContent).toContain('replacement');
    expect(api.mock.calls.map(([op]) => op)).toEqual(['history', 'approve', 'history']);
    expect(api.mock.calls[1][1]).toMatchObject({ ref: 'original', key: thread.key, decision });
    expect(document.querySelector('textarea')?.value).toBe('等负责人回复再通知。');
  } finally {
    act(() => root.unmount());
    document.body.replaceChildren();
    vi.unstubAllGlobals();
  }
});
