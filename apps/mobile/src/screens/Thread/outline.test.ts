import { chatOutline, earlierMessages, findEarlierQuote, findOutline, hasChatOutline, isOutlineTarget, outlineDestination, outlineExcerpt, readingReply, replyHeadings, stepOutline } from './outline';
import type { ThreadTimelineItem } from './model';
import type { UiMessage } from '../../types/chat';

function row(id: string, text: string, more: Partial<UiMessage> = {}): ThreadTimelineItem {
  return { type: 'message', key: 'message:' + id, message: { role: 'assistant', id, text, ...more } };
}

describe('local chat outline', () => {
  it('finds only earlier speech and refreshes a quote against the same row after paging', () => {
    const text = '> North gate\n> at noon\n\nAny other entrance?';
    const note = 'From Kite\n> North gate\n\nThe north gate works.';
    const rows = [
      row('first', 'North gate. North gate!'),
      row('mine', note, { role: 'user' }),
      row('echo', '> North gate\n\nSure?', { role: 'user' }),
      row('private', 'North gate', { role: 'tool' }),
      row('next', 'North gate', { role: 'user', delivery: 'queued' }),
      row('stream', 'North gate', { streaming: true }),
      row('ask', text, { role: 'user' }),
      row('later', 'North gate'),
    ];
    const result = findEarlierQuote(rows, 'ask', text, 'none')!;
    expect(result).toMatchObject({ messageKey: 'message:mine', start: 'From Kite\nNorth gate\nThe '.length,
      search: { term: 'North gate', index: 0, count: 3, quote: { messageKey: 'message:ask', text } } });
    const selected = result.search!;
    const page = earlierMessages([row('page', 'north gate'), ...rows], selected.quote!);
    const earlier = stepOutline(page, selected, 1)!;
    expect(earlier).toMatchObject({ messageKey: 'message:first', start: 12, search: { count: 4, index: 1, quote: selected.quote } });
    expect(stepOutline(page, earlier.search!, -1)?.messageKey).toBe('message:mine');
    expect(earlierMessages(rows.slice(0, 6), selected.quote!)).toEqual([]);
    expect(findEarlierQuote(rows, 'ask', text + '!', 'none')).toBeUndefined();
    expect(findEarlierQuote(rows, 'mine', note, 'none')).toBeUndefined();
  });

  it('falls back to a plain selection and reports missing text without jumping to a later answer', () => {
    const text = '> **北门**\n\n几点？';
    const ask = row('ask', text, { role: 'user' });
    const read = (rows: ThreadTimelineItem[]) => findEarlierQuote(rows, 'ask', text, 'No match');
    expect(read([row('map', '从北门进。'), ask])).toMatchObject({
      start: 1, end: 3, search: { count: 1, term: '北门' },
    });
    expect(read([ask, row('later', '**北门**')])).toMatchObject({
      messageKey: 'message:ask', label: 'No match', start: 0, end: 0, search: { count: 0 },
    });
    expect(read([row('ask', text, { role: 'user', delivery: 'held' })])).toBeUndefined();
  });

  it('preserves exact source slices, repeated headings and author identity', () => {
    const body = 'Introduction\r\n# First\r\nA\r\n## First ###\r\nB';
    const entries = chatOutline([
      row('one', '# A request', { role: 'user' }),
      row('peer', 'Another idea', { role: 'user', attribution: { channel: 'slack', sender: { name: 'Lina' } } }),
      row('two', body),
    ], 'Assistant', 'Me');
    expect(entries.map(e => e.author)).toEqual(['Me', 'Lina', 'Assistant', 'Assistant', 'Assistant']);
    expect(entries.map(e => e.title)).toEqual(['A request', 'Another idea', 'Introduction', 'First', 'First']);
    expect(entries.slice(-2).map(e => e.section)).toEqual(['# First\r\nA\r\n', '## First ###\r\nB']);
    expect(new Set(entries.map(e => e.key)).size).toBe(entries.length);
    expect(entries[4].messageKey).toBe('message:two');
    expect(findOutline(entries, 'introduction').results[0].entry).toBe(entries[2]);
  });

  it('finds a chapter once and reveals a match beyond its title with the original capitalization', () => {
    const entries = chatOutline([row('x', '## Now\n' + 'word '.repeat(50) + 'By the Sea.\n\n## Later\nCafé')], 'Agent', 'You');
    expect(findOutline(entries, 'now').results.map(hit => hit.entry.title)).toEqual(['Now']);
    expect(entries.map(e => e.title)).toEqual(['Now', 'Later']);
    expect(entries[0].key).toBe('message:x');
    expect(findOutline(entries, 'agent').results.map(hit => hit.entry)).toEqual([entries[0]]);
    expect(entries[0].section).toMatch(/^## Now/);
    const excerpt = (query: string) => outlineExcerpt(findOutline(entries, query).results[0], query);
    expect(excerpt('now')).toMatchObject({ chapterBody: false, hit: 'Now' });
    expect(excerpt('sea')).toMatchObject({ before: expect.stringMatching(/^….*By the $/), hit: 'Sea', after: '.', chapterBody: true });
    expect(excerpt('café')).toMatchObject({ hit: 'Café', chapterBody: true });
  });

  it('resolves a repeated Chinese phrase to the selected occurrence, including a later chapter', () => {
    const text = '# First\n午后。\n## 👩🏽‍💻 Map\r\n午后看书，午后见面。';
    const reply = row('a', text);
    const entries = chatOutline([reply], 'Kite', 'You');
    const { results } = findOutline(entries, '午后');
    expect(new Set(results.map(hit => hit.key)).size).toBe(3);
    const targets = results.map(hit => outlineDestination(hit, '午后'));
    expect(targets.map(target => text.slice(target.start, target.end))).toEqual(['午后', '午后', '午后']);
    expect(targets[0].start).toBe(text.lastIndexOf('午后'));
    expect(targets[1].start).toBe(text.indexOf('午后看'));
    expect(targets[2].start).toBe(text.indexOf('午后'));
    expect(targets[1].label).toBe('午后看书，午后见面。');
    expect(isOutlineTarget(reply, targets[0])).toBe(true);
    expect(isOutlineTarget(row('a', text + 'x'), targets[0])).toBe(false);
    expect(isOutlineTarget(row('a', text, { streaming: true }), targets[0])).toBe(false);
    expect(isOutlineTarget(row('b', text), targets[0])).toBe(false);
    expect(findOutline(entries, ' ').results.map(result => result.entry)).toEqual(entries);
    const chapter = outlineDestination(findOutline(entries, '').results[1], '');
    expect(text.slice(chapter.start, chapter.end)).toBe('👩🏽‍💻 Map');
  });

  it('steps from stable occurrences as older and newer messages arrive and drops removed results', () => {
    const reply = row('one', '午后散步，午后看书。');
    const initial = chatOutline([reply], 'Kite', 'You');
    const match = findOutline(initial, '午后').results[0];
    const target = outlineDestination(match, '午后', { index: 0, count: 2, more: false });
    const updated = chatOutline([row('old', '午后'), reply, row('new', '午后拍照')], 'Kite', 'You');
    expect(stepOutline(updated, target.search!, 1)).toMatchObject({ messageKey: 'message:one', start: 0, search: { index: 2, count: 4 } });
    expect(stepOutline(updated, target.search!, -1)).toMatchObject({ messageKey: 'message:new', start: 0 });
    expect(stepOutline([], target.search!, -1)).toBeUndefined();
  });

  it('searches the visible attribution, quote and note, but validates the original message before navigating', () => {
    const text = '🌿 Park\r\n> First\r\n> Park walk\r\n\r\nPark again';
    const message = row('q', text, { role: 'user' });
    const entries = chatOutline([message], 'Kite', 'You');
    const hits = findOutline(entries, 'park').results.map(result => outlineDestination(result, 'park'));
    expect(entries[0].source).toBe('🌿 Park\nFirst\nPark walk\nPark again');
    expect(findOutline(entries, '>').results).toHaveLength(0);
    expect(hits.map(hit => hit.start)).toEqual([24, 14, 3]);
    expect(hits.every(hit => isOutlineTarget(message, hit))).toBe(true);
    expect(isOutlineTarget(row('q', entries[0].source, { role: 'user' }), hits[0])).toBe(false);
  });

  it('keeps the latest 500 occurrences across messages and reports overflow only if necessary', () => {
    const entries = chatOutline([row('old', 'y'), row('new', 'y'.repeat(500))], 'Agent', 'You');
    const { results, more } = findOutline(entries, 'Y');
    expect(results).toHaveLength(500);
    expect(results[0].at).toBe(499);
    expect(results[499].entry.messageKey).toBe('message:new');
    expect(more).toBe(true);
    expect(findOutline(entries.slice(1), 'Y').more).toBe(false);
  });

  it('ignores code fences of either kind, malformed closers, quotes, nested code and empty headings', () => {
    const lines = [
      '````js', '# a', '```', '## b', '~~~~', '# c', '````invalid', '# d', '`````',
      '  ## Valid', ' ~~~ text', '# e', '  ~~~', '> # f', '    # g', '####### h', '#i', '## ###',
      '   ###### Final ###',
    ];
    expect(replyHeadings(lines.join('\n')).map(h => h.title)).toEqual(['Valid', 'Final']);
    expect(replyHeadings('```\n## Unterminated')).toEqual([]);
  });

  it('keeps the header clear for small chats and never indexes non-conversation rows or streams', () => {
    const long = 'A'.repeat(500);
    const excluded = [row('stream', long, { streaming: true }), row('tool', long, { role: 'tool' }),
      row('system', long, { role: 'system' }), row('draft', long, { role: 'user', delivery: 'queued' }), row('blank', ' \n')];
    expect(chatOutline(excluded, 'Agent', 'You')).toEqual([]);
    expect(hasChatOutline(excluded)).toBe(false);
    expect(hasChatOutline([row('short', 'A short answer')])).toBe(false);
    expect(hasChatOutline([row('reply', long)])).toBe(true);
    expect(hasChatOutline(Array.from({ length: 8 }, (_, i) => row(String(i), 'ok')))).toBe(true);
    expect(readingReply('# Brief\n' + 'A'.repeat(84))).toBe(true);
    expect(readingReply('A short answer')).toBe(false);
  });
});
