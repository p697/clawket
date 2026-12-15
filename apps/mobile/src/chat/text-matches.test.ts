import { chatMatchPosition, literalMatches, matchExcerpt, stepChatMatch } from './text-matches';

describe('in-chat text matches', () => {
  it('moves between newer and older hits with a shared wrap point and bounded count', () => {
    expect(stepChatMatch(0, 1, 3)).toBe(1);
    expect(stepChatMatch(0, -1, 3)).toBe(2);
    expect(stepChatMatch(2, 1, 3)).toBe(0);
    expect(stepChatMatch(0, -1, 0)).toBe(-1);
    expect(chatMatchPosition(1, 3, false)).toBe('2 / 3');
    expect(chatMatchPosition(499, 500, true)).toBe('500 / 500+');
  });

  it('keeps raw UTF-16 offsets after emoji and characters with longer lowercase forms', () => {
    const text = 'İ 👩🏽‍💻 京都 / 京都';
    const find = literalMatches(' 京都 ');
    expect(find.first(text)).toBe(text.indexOf('京都'));
    expect(find.latest(text, 2)).toEqual([text.indexOf('京都'), text.lastIndexOf('京都')]);
    expect(find.latest(text, 1)).toEqual([text.lastIndexOf('京都')]);
    expect(literalMatches('👩🏽‍💻').first(text)).toBe(2);
  });

  it('treats metacharacters literally and starts each search from the beginning', () => {
    const find = literalMatches('a[.]');
    expect(find.first('a. A[.]')).toBe(3);
    expect(find.latest('a[.]A[.]a[.]', 2)).toEqual([4, 8]);
    expect(find.first('A[.]')).toBe(0);
    expect(literalMatches(' ').first('abc')).toBe(-1);
    expect(literalMatches(' ').latest('abc', 4)).toEqual([]);
  });

  it('leaves complete characters at both cutoffs and preserves the selected occurrence', () => {
    const text = 'old 👩🏽‍💻' + '河'.repeat(11) + 'Picnic' + '水'.repeat(41) + '🐈‍⬛ end';
    expect(matchExcerpt(text, text.indexOf('Picnic'), 6)).toEqual({
      before: '…👩🏽‍💻' + '河'.repeat(11), hit: 'Picnic', after: '水'.repeat(41) + '🐈‍⬛…',
    });
    expect(matchExcerpt('午后，午后再见。', 3, 2)).toEqual({ before: '午后，', hit: '午后', after: '再见。' });
  });

  it('shows a compact preview around a literal hit without slicing an emoji or changing its case', () => {
    const find = literalMatches(' a[.] ');
    const text = 'İ earlier context 👩🏽‍💻' + '河'.repeat(5) + 'A[.]' + '水'.repeat(41) + '🐈‍⬛ end';
    expect(find.preview(text)).toEqual({
      before: '…👩🏽‍💻' + '河'.repeat(5), hit: 'A[.]', after: '水'.repeat(41) + '🐈‍⬛…',
    });
    expect(literalMatches('摊位').preview('周六的 14 个摊位已到齐。')).toEqual({
      before: '周六的 14 个', hit: '摊位', after: '已到齐。',
    });
    expect(find.preview(undefined)).toBeUndefined();
    expect(find.preview('a.')).toBeUndefined();
    expect(literalMatches(' ').preview(text)).toBeUndefined();
  });
});
