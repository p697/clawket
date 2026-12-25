import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { savedPart } from '../src/stream';
import { TimelineRows } from '../src/timeline-rows';

it('shows a reply once while the history already has a part of it', () => {
  const row = { role: 'assistant' as const, id: 'a', text: 'The roof' };
  const rows = [{ role: 'user' as const, id: 'q', text: 'Is the roof dry?' }, row];
  const part = (streaming: string, text = row.text) => savedPart({ ...row, text }, streaming);
  expect([part('The roof'), part('The roof of the shed'), part('The roof of the', 'The roof of the shed')]).toEqual(['all', 'beginning', 'all']);
  // Another paragraph, one that may only begin the same way, nothing written yet, and a question.
  expect([part('I look first.'), part('The', 'The forecast is in.'), part(''), savedPart(rows[0], 'Is the roof dry?')]).toEqual(Array(4).fill(undefined));
  // A row with files keeps them on screen.
  expect(savedPart({ ...row, attachments: [{ type: 'image' }] } as typeof row, 'The roof of the shed')).toBeUndefined();

  const shown = (streaming: string) => {
    const action = vi.fn();
    const saved = savedPart(rows.at(-1), streaming);
    return renderToStaticMarkup(
      <TimelineRows
        all={rows}
        actions={{ current: {
          retry: action, find: action, findQuote: action, dismiss: action, open: action, forward: action,
          copy: action, reply: action, invalidSelection: action, record: action,
        } }}
        seed={{ current: { text: '', open: false } }}
        work={{ folded: new Set(), after: new Map(), events: new Map(), earlier: false }}
        liveTail={saved === 'all'} hideTail={saved === 'beginning'} local canWrite canFind retryDisabled={false} replyDisabled={false}
        sentId="" replyId="" copied="" delivery="sent"
      />,
    );
  };
  expect(shown('The roof of the shed')).not.toContain('data-at="1"');
  for (const streaming of ['The roof', '', 'I look first.']) expect(shown(streaming)).toContain('data-at="1"');
  expect(shown('The roof of the shed')).toContain('data-at="0"');
});
