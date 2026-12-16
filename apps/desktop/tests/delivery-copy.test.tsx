import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { PendingDelivery } from '../src/delivery';
import { draftLines, Drafts } from '../src/outbox';
import { TimelineRows } from '../src/timeline-rows';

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
