import type { Pic, Up } from '@clawket/inbox';
import { base64, forConnection, keptPictures, PART, range, safeName, Transfer } from './picture-files';

const id = 'a'.repeat(32);
const info: Pic = { id, mime: 'image/png', name: 'cat.png', size: 2 };
const ref = { pic: id, mime: 'application/pdf', name: '../../other.pdf' };
const read = jest.fn(async () => 'aGk=');
const open = jest.fn(() => ({ info, read }));
beforeEach(() => jest.clearAllMocks());

it('uses trusted metadata, never the type or path supplied by the page', async () => {
  expect(await forConnection([ref], open)).toEqual([{ name: 'cat.png', mime: 'image/png', data: 'aGk=' }]);
  expect(open).toHaveBeenCalledWith(id);
});

it('refuses more than six, inline bytes and paths, and counts sizes before opening the payload', async () => {
  for (const bad of [Array(7).fill(ref), [{ ...ref, pic: '../other' }], [{ data: 'hi' }], [{ upload: 'x' }]]) {
    await expect(forConnection(bad, open)).rejects.toHaveProperty('why');
  }
  expect(open).not.toHaveBeenCalled();
  await expect(forConnection([ref, ref], () => ({ info: { ...info, size: 3 * 1024 * 1024 }, read })))
    .rejects.toMatchObject({ why: { say: 'error.tooLarge' } });
  expect(read).not.toHaveBeenCalled();
});

it('fails a missing attachment before a write', async () => {
  await expect(forConnection([ref], () => ({ info, read: async () => { throw new Error('gone'); } })))
    .rejects.toMatchObject({ why: { say: 'file.gone' } });
});

it('retains pictures referenced by a draft or an unsettled send', () => {
  const second = 'b'.repeat(32);
  const keys = keptPictures({ drafts: { k: { text: '', pics: [info] } }, outbox: [
    { nonce: 'id', text: '', at: 1, pics: [info, { ...info, id: second }], state: 'unsure' },
  ] });
  expect([...keys]).toEqual([id, second]);
});

it('range checks before reading, includes the tail and encodes a full part without overflowing the stack', () => {
  for (const [at, count] of [[-1, 1], [0.5, 1], [0, 0], [0, PART + 1], [5, 1]]) {
    expect(() => range(5, at!, count!)).toThrow();
  }
  expect(range(5, 3, PART)).toEqual({ count: 2, more: false });
  expect(range(PART + 1, 0, PART)).toEqual({ count: PART, more: true });
  const bytes = new Uint8Array(PART).fill(255);
  expect(atob(base64(bytes))).toBe(String.fromCharCode(255).repeat(PART));
});

it('keeps readable names and extensions without hidden or nested paths', () => {
  expect(safeName('...')).toBe('attachment');
  expect(safeName(' ../some\\file%2f\u202e.jpg')).not.toMatch(/[\/%\\\u202e]|^\./);
  expect(safeName('📚'.repeat(150) + '.docx')).toBe('📚'.repeat(55) + '.docx');
});

function download() {
  const first: Extract<Up, { t: 'file' }> = {
    v: 1, run: '1', t: 'file', id, name: 'report.pdf', mime: 'application/pdf', at: 0, data: 'YWJj', more: true, then: 'share',
  };
  const last = { ...first, at: 3, data: 'ZA==', more: false };
  const output: number[] = [];
  const writer = { append: (bytes: Uint8Array) => output.push(...bytes), remove: jest.fn(), show: jest.fn(async () => undefined) };
  const transfer = new Transfer(() => writer);
  return { first, last, output, writer, transfer };
}

it('shows a complete file once and never hands over an incomplete one', async () => {
  const { first, last, transfer, writer, output } = download();
  await transfer.put(first);
  expect(writer.show).not.toHaveBeenCalled();
  await transfer.put(last);
  expect(output).toEqual([97, 98, 99, 100]);
  expect(writer.show).toHaveBeenCalledTimes(1);
  await expect(transfer.put(last)).rejects.toHaveProperty('why');
});

it.each([{ at: 4 }, { at: 0 }, { data: 'bad!' }, { mime: 'image/jpeg' }, { name: 'changed' }])(
  'discards a transfer on a gap, repeated bytes or changed metadata %p', async (change) => {
    const { first, last, transfer, writer } = download();
    await transfer.put(first);
    await expect(transfer.put({ ...last, ...change })).rejects.toHaveProperty('why');
    expect(writer.remove).toHaveBeenCalledTimes(1);
    expect(writer.show).not.toHaveBeenCalled();
  },
);

it('cancels incomplete transfers on reset and refuses an oversized part', async () => {
  const { first, last, transfer, writer } = download();
  await transfer.put(first);
  transfer.reset();
  expect(writer.remove).toHaveBeenCalledTimes(1);
  await expect(transfer.put(last)).rejects.toHaveProperty('why');
  await expect(transfer.put({ ...first, data: 'a'.repeat(400000) })).rejects.toHaveProperty('why');
  expect(writer.show).not.toHaveBeenCalled();
});

it('frees an abandoned download without sharing a stale file or blocking a later request', async () => {
  jest.useFakeTimers();
  try {
    const { first, last, transfer, writer } = download();
    await transfer.put(first);
    jest.advanceTimersByTime(30_001);
    expect(writer.remove).toHaveBeenCalledTimes(1);
    await expect(transfer.put(last)).rejects.toHaveProperty('why');
    await transfer.put({ ...first, id: 'other', more: false });
    expect(writer.show).toHaveBeenCalledTimes(1);
  } finally { jest.useRealTimers(); }
});
