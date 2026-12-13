import { chatOutline, hasChatOutline, outlineExcerpt, readingReply, replyHeadings } from './outline';
import type { ThreadTimelineItem } from './model';
import type { UiMessage } from '../../types/chat';

function row(id: string, text: string, more: Partial<UiMessage> = {}): ThreadTimelineItem {
  return { type: 'message', key: 'message:' + id, message: { role: 'assistant', id, text, ...more } };
}

describe('local chat outline', () => {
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
    expect(entries[2].search).toContain('introduction');
  });

  it('finds a chapter once and reveals a match beyond its title with the original capitalization', () => {
    const entries = chatOutline([row('x', '## Now\n' + 'word '.repeat(50) + 'By the Sea.\n\n## Later\nCafé')], 'Agent', 'You');
    expect(entries.filter(entry => entry.search.includes('now')).map(entry => entry.title)).toEqual(['Now']);
    expect(entries.map(e => e.title)).toEqual(['Now', 'Later']);
    expect(entries[0].key).toBe('message:x');
    expect(entries[0].search).toContain('agent');
    expect(entries[0].section).toMatch(/^## Now/);
    expect(outlineExcerpt(entries[0], 'now')).toBeUndefined();
    expect(outlineExcerpt(entries[0], 'sea')).toMatch(/^….*By the Sea\.$/);
    expect(outlineExcerpt(entries[1], 'café')).toContain('Café');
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
