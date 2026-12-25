import type { Bytes } from '@clawket/inbox';
import { expect, it } from 'vitest';
import { answerBytes, rangeOf } from './byte-answer';

it('knows one range, and takes everything else for the whole file', () => {
  expect(rangeOf('bytes=0-9')).toEqual({ from: 0, to: 9 });
  expect(rangeOf('bytes=5-')).toEqual({ from: 5 });
  expect(rangeOf('bytes=-5')).toEqual({ last: 5 });
  for (const none of [undefined, '', 'bytes=-', 'bytes=9-0', 'bytes=0-1,4-5', 'bytes=a-b', 'items=0-1', 'bytes=0x1-9', 'bytes=1e3-', `bytes=${'9'.repeat(20)}-`]) expect(rangeOf(none), none).toBeUndefined();
});

const file = Buffer.from(Array.from({ length: 1_000 }, (_, index) => index % 251));
const reader = (more: Partial<Bytes> = {}) => {
  const parts: unknown[] = [];
  const read = async (part: { at: number; n: number } | 'small'): Promise<Bytes> => {
    parts.push(part);
    // Never more than some of it at once.
    const data = part === 'small' ? file.subarray(0, 3) : file.subarray(part.at, part.at + Math.min(part.n, 300));
    return { data, size: file.length, mime: 'video/mp4', name: 'a.mp4', ...more };
  };
  return { parts, read };
};
const all = async (body: AsyncIterable<Uint8Array>): Promise<Buffer> => {
  const pieces: Uint8Array[] = [];
  for await (const piece of body) pieces.push(piece);
  return Buffer.concat(pieces);
};

it('answers with the whole file or with one part of it', async () => {
  const cases: [string | null, number, number, number, string?][] = [
    [null, 200, 0, 1_000], ['bytes=0-', 206, 0, 1_000, 'bytes 0-999/1000'], ['bytes=10-19', 206, 10, 20, 'bytes 10-19/1000'],
    ['bytes=900-5000', 206, 900, 1_000, 'bytes 900-999/1000'], ['bytes=-1', 206, 999, 1_000, 'bytes 999-999/1000'], ['bytes=-5000', 206, 0, 1_000, 'bytes 0-999/1000'],
    ['bytes=1000-', 416, 0, 0, 'bytes */1000'], ['bytes=-0', 416, 0, 0, 'bytes */1000'], ['words', 200, 0, 1_000],
  ];
  for (const [header, status, from, to, range] of cases) {
    const { read } = reader();
    const answer = await answerBytes(header, false, read);
    expect([answer.status, answer.headers['content-range'], answer.headers['content-length']], String(header)).toEqual([status, range, String(to - from)]);
    expect(await all(answer.body), String(header)).toEqual(file.subarray(from, to));
  }
  const { parts, read } = reader();
  expect(await all((await answerBytes('bytes=0-9', true, read)).body)).toHaveLength(3);
  expect(parts).toEqual(['small']);
});

it('is an empty file as it is, and never one that ended early', async () => {
  const empty = await answerBytes(null, false, async () => ({ data: new Uint8Array(), size: 0 }));
  expect([empty.status, empty.headers['content-length'], (await all(empty.body)).length]).toEqual([200, '0', 0]);
  let read = 0;
  const cut = await answerBytes(null, false, async () => ({ data: (read += 1) > 1 ? new Uint8Array() : new Uint8Array(10), size: 20 }));
  await expect(all(cut.body)).rejects.toThrow('ends early');
});

it('lets nothing be opened as a page, and writes no name into a head as it stands', async () => {
  const headersOf = async (mime: string, name = 'a'): Promise<Record<string, string>> => (await answerBytes(null, false, reader({ mime, name }).read)).headers;
  for (const mime of ['image/png', 'video/mp4', 'audio/mpeg']) expect((await headersOf(mime))['content-disposition']).toMatch(/^inline;/);
  for (const mime of ['text/html', 'application/pdf', 'application/xhtml+xml', 'text/plain', '']) expect((await headersOf(mime))['content-disposition'], mime).toMatch(/^attachment;/);
  expect(await headersOf('image/svg+xml')).toMatchObject({ 'content-security-policy': expect.stringContaining('sandbox') });
  const odd = await headersOf('text/html\r\nset-cookie: a=b', 'a"\r\nx: y;é\ud800\'(1).png');
  expect(odd).toMatchObject({ 'content-type': 'application/octet-stream', 'content-disposition': "attachment; filename*=UTF-8''a%22%0D%0Ax%3A%20y%3B%C3%A9%EF%BF%BD%27%281%29.png" });
});
