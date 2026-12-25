import { expect, test } from 'vitest';
import { fromBase64Url, toBase64Url } from '../src/bytes';
import { readFailure } from '../src/channel';
import { readHint } from '../src/wire';
import { bytes, codeFrom, toHex } from './kit';

test('base64url agrees with Node and has one text for the same bytes', () => {
  for (let size = 0; size < 70; size += 1) {
    const value = new Uint8Array(size).map((_, index) => (index * 97 + size * 31) & 255);
    const text = Buffer.from(value).toString('base64url');
    expect(toBase64Url(value)).toBe(text);
    expect(toHex(fromBase64Url(text)!)).toBe(toHex(value));
  }
  for (const bad of ['A', 'AAAAA', 'AB', 'AAB', 'AA==', 'A+', 'A/', 'A A', ' AA', 'AA\n', 'Aé', '😀A']) expect(fromBase64Url(bad), bad).toBeUndefined();
});

test('hints are four fixed shapes, and anything else is nothing', () => {
  for (const t of ['here', 'away', 'again']) expect(readHint(`{"t":"${t}","x":1}`)).toEqual({ t });
  expect(readHint('{"t":"version","min":1,"max":2}')).toEqual({ t: 'version', min: 1, max: 2 });
  const bad = [
    '', '{', 'null', '[]', '"here"', '{}', '{"t":"removed"}', '{"t":"version"}', '{"t":"version","min":2,"max":1}',
    '{"t":"version","min":"1","max":2}', '{"t":"version","min":-1,"max":2}', `{"t":"here","x":"${'x'.repeat(300)}"}`,
  ];
  for (const text of bad) expect(readHint(text), text).toBeUndefined();
});

test('a failure without a known code proves nothing about what happened', async () => {
  expect(readFailure(bytes('{"code":"gone","error":{"say":"error.handled"}}'))).toEqual({ code: 'gone', error: { say: 'error.handled' } });
  expect(readFailure(bytes('{"code":"busy"}'))).toEqual({ code: 'busy' });
  for (const text of ['{"code":"later"}', '{"code":7}', '{}', '{"code":"constructor"}']) expect(readFailure(bytes(text)), text).toEqual({ code: 'failed' });
  for (const text of ['', '[]', '"gone"', 'null']) expect(await codeFrom(() => readFailure(bytes(text))), text).toBe('bad_message');
});
