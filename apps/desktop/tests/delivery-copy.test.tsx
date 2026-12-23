import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PendingDelivery } from '../src/delivery';
import { draftLines, Drafts } from '../src/outbox';
import { TimelineRows } from '../src/timeline-rows';
import { refusalText } from '../src/copy';
import { SEND_REFUSALS } from '@clawket/agent-protocol';

it.each(['unknown', 'rejected'] as const)('keeps %s distinct in the chat, draft list and receipt panel', status => {
  const drafts = new Drafts();
  drafts.set('a', { text: 'Check the market', epoch: 1 });
  const echo = drafts.begin('a', false, undefined, 'chat')!;
  drafts.set('a', { ...drafts.get('a')!, text: 'Next idea' });
  drafts.settle('a', echo.nonce, status);
  const draft = drafts.get('a')!;
  const label = status === 'unknown' ? '发送待确认' : '未发送';
  expect(draftLines(draft)).toEqual([{ label, text: echo.text }, { label: '草稿', text: draft.text }]);
  const action = vi.fn();
  const panel = renderToStaticMarkup(
    <PendingDelivery draft={draft} changed={false} blocked={false} busy={false} check={action} release={action} restore={action} />,
  );
  expect(panel).toContain(`上一条${label}`);
  const actions = {
    retry: action, find: action, findQuote: action, dismiss: action, open: action, forward: action,
    copy: action, reply: action, invalidSelection: action, record: action,
  };
  const chat = renderToStaticMarkup(
    <TimelineRows
      all={['other', echo.nonce].map(id => ({ role: 'user', text: echo.text, id, idempotencyKey: id }))}
      actions={{ current: actions }}
      seed={{ current: { text: '', open: false } }}
      work={{ folded: new Set(), after: new Map(), events: new Map(), earlier: false }}
      liveTail={false} local canWrite canFind retryDisabled={false} replyDisabled={false}
      sentId={echo.nonce} replyId="" copied="" delivery={status}
    />,
  );
  expect(chat.split(`aria-label="${label}"`)).toHaveLength(2);
  expect(action).not.toHaveBeenCalled();
});

it('gives every refusal its own Chinese line that fits this client', () => {
  const lines = SEND_REFUSALS.map(refusalText);
  expect(new Set(lines).size).toBe(SEND_REFUSALS.length);
  for (const line of lines) {
    expect(line).toMatch(/^[\u4e00-\u9fff]|^Agent /);
    expect(line).not.toContain('手机');
  }
});

it.each([true, false])('shows the reason beside a held message only in its own conversation (changed=%s)', changed => {
  const drafts = new Drafts();
  drafts.set('a', { text: 'Check the market', epoch: 1 });
  const echo = drafts.begin('a', false, undefined, 'chat')!;
  drafts.set('a', { ...drafts.get('a')!, text: 'Next idea' });
  drafts.settle('a', echo.nonce, 'rejected', 'send_in_use');
  const action = vi.fn();
  const reason = refusalText('send_in_use');
  const panel = renderToStaticMarkup(
    <PendingDelivery draft={drafts.get('a')!} reason={reason} changed={changed} blocked={false} busy={false}
      check={action} release={action} restore={action} />,
  );
  expect(panel.includes(reason)).toBe(!changed);
  expect(panel).toContain('草稿暂不能发送');
});
