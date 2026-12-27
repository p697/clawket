import { describe, expect, it } from 'vitest';
import { agentFace } from './agents';
import { fileKind, fileSize, filesSent, imagePayloadMimeType, mimeOf, pullRequestId, stripOpenClawMediaDirectives, takeMedia } from './files';

describe('a file', () => {
  it.each([
    ['menu.PNG', 'image/png', 'image'],
    ['walk.mov', 'video/quicktime', 'video'],
    ['memo.m4a', 'audio/mp4', 'audio'],
    ['notes.md', 'text/plain', 'text'],
    ['plan.pdf', 'application/pdf', 'doc'],
    // Never as what a browser would run.
    ['page.html', 'application/octet-stream', 'doc'],
    ['Makefile', 'application/octet-stream', 'doc'],
    ['x.constructor', 'application/octet-stream', 'doc'],
  ])('%s is %s, a %s', (name, mime, kind) => {
    expect(mimeOf(name)).toBe(mime);
    expect(fileKind(name)).toBe(kind);
  });

  it('has a size in the language of the reader', () => {
    const plain = (bytes: number, language: string) => fileSize(bytes, language).replace(/[\u00a0\u202f]/g, ' ');
    expect([1, 800, 1400, 2_540_000, 25_503_977, 3.2e9].map((bytes) => plain(bytes, 'en'))).toEqual([
      '1 byte', '800 bytes', '1 kB', '2.5 MB', '26 MB', '3.2 GB',
    ]);
    expect(plain(2_540_000, 'de')).toBe('2,5 MB');
  });
});

it('says what a reply without words sent', () => {
  expect(filesSent([])).toBeUndefined();
  expect(filesSent(['a.png', 'b.jpg', 'c.webp'])).toEqual({ say: 'file.sentImages', with: { count: 3 } });
  expect(filesSent(['a.mp4'])).toEqual({ say: 'file.sentVideos', with: { count: 1 } });
  expect(filesSent(['a.png', 'b.md'])).toEqual({ say: 'file.sentFiles', with: { count: 2 } });
});

it('takes a line that hands a file over out of the text, never an example in code', () => {
  const text = 'Done.\nMEDIA:/a/b.png\n```\nMEDIA:/a/b.png\n```\nMEDIA: `/a/c.png`';
  const asked: string[] = [];
  const take = (address: string) => asked.push(address) > 0 && address === '/a/b.png';
  expect(takeMedia(text, take)).toBe('Done.\n```\nMEDIA:/a/b.png\n```\nMEDIA: `/a/c.png`');
  expect(asked).toEqual(['/a/b.png', '/a/c.png']);
});

it('leaves a web address to open, and takes away what the 3.x clients take away', () => {
  const lines = ['See', 'MEDIA:https://example.com/a.png', 'MEDIA:report.pdf', 'MEDIA: ./b.png'];
  expect(takeMedia(lines.join('\n'), (address) => !/^https?:/.test(address))).toBe('See\nhttps://example.com/a.png');
  expect(stripOpenClawMediaDirectives(lines.join('\n'))).toBe('See\nMEDIA:report.pdf');
  // Code is told apart the same way for both: a longer fence holds shorter ones, and may stand in a list.
  for (const code of ['````\n```\nMEDIA:/a.png\n```\n````', '1. So:\n     ```\n     MEDIA:/a.png\n     ```', '```\r\nMEDIA:/a.png\r\n```\r']) {
    expect([stripOpenClawMediaDirectives(code), takeMedia(code, () => true)]).toEqual([code, code]);
  }
});

it('knows a pull request by its address', () => {
  expect(pullRequestId('https://github.com/example/cafe/pull/12/files#diff')).toBe('example/cafe#12');
  for (const other of ['https://github.com/example/cafe/issues/12', 'https://github.com.example.com/a/b/pull/1', 'http://github.com/a/b/pull/1']) {
    expect(pullRequestId(other), other).toBeUndefined();
  }
});

it('names an Agent this client does not know by its id, and a local model in the language of the reader', () => {
  expect(agentFace('local-model').name).toEqual({ say: 'name.localModel' });
  expect(agentFace('claude-code')).toMatchObject({ name: 'Claude Code', window: 'Claude' });
  expect(agentFace('pi').window).toEqual({ say: 'name.app.terminal' });
  for (const id of ['newcomer', 'constructor']) expect(agentFace(id)).toEqual({ name: id, picture: 'agent.png', window: id });
});

it.each([
  ['/9j/', 'image/jpeg'], ['iVBORw0KGgo=', 'image/png'], ['R0lGODlh', 'image/gif'],
  ['UklGRgAAAABXRUJQ', 'image/webp'], ['UklGRgAAAABXQVZF', undefined],
  ['***', undefined], ['aGk=', undefined], ['', undefined],
])('checks image bytes before trusting the reported type (%s)', (data, type) => {
  expect(imagePayloadMimeType(data)).toBe(type);
});
