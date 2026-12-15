import { literalMatches, matchExcerpt } from './text-matches';

describe('in-chat text matches', () => {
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
});
