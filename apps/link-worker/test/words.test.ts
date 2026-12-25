import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { fullBudget, spend, type Budget } from '../src/budget';
import { readControl } from '../src/control';
import { count, trafficOf } from '../src/observe';
import { provesRoom } from '../src/proof';
import { fromBase64Url, toBase64Url } from '../src/text';
import { Identity } from './relay';

const MB = 1024 * 1024;

describe('a budget', () => {
  it('holds 64 MB, gives 1 MB a second back and never more than it holds', () => {
    const start = fullBudget(1_000);
    const nearly = spend(start, 64 * MB - 256, 1_000)!;
    expect(nearly).toEqual({ left: 0, at: 1_000 });
    expect(spend(nearly, 0, 1_000)).toBeUndefined();
    expect(spend(nearly, MB - 256, 1_999)).toBeUndefined();
    expect(spend(nearly, MB - 256, 2_000)).toEqual({ left: 0, at: 2_000 });
    expect(spend(nearly, 0, 9_999_999)!.left).toBe(64 * MB - 256);
  });

  it('gives nothing back to a stranger or for a clock that went backwards', () => {
    expect(spend({ left: 100, at: 0 }, 0, 9_999_999, false)).toBeUndefined();
    expect(spend({ left: 300, at: 5_000 }, 0, 1_000)).toEqual({ left: 44, at: 5_000 });
  });

  it('runs out on empty frames as well', () => {
    let budget: Budget | undefined = fullBudget(0);
    let frames = 0;
    while ((budget = spend(budget, 0, 0))) frames += 1;
    expect(frames).toBe(64 * MB / 256);
  });
});

describe('the words of a computer', () => {
  it('are read field by field, and what is not known or not whole is ignored', () => {
    const kid = 'AAAAAAAAAAA';
    const said: [unknown, unknown][] = [
      [{ t: 'keep', id: 7, more: 1 }, { t: 'keep', id: 7 }],
      [{ t: 'version', id: 7, min: 1, max: 2, x: {} }, { t: 'version', id: 7, min: 1, max: 2 }],
      [{ t: 'keys', kids: [kid, 'short', 5, null] }, { t: 'keys', kids: [kid] }],
      [{ t: 'acted', n: 1, b: 'AAAA' }, { t: 'acted', n: 1, b: 'AAAA' }],
      [{ t: 'push', n: 1, p: { token: 'secret' } }, { t: 'push', n: 1 }],
      [{ t: 'keep' }, undefined], [{ t: 'keep', id: '7' }, undefined], [{ t: 'drop', id: -1 }, undefined], [{ t: 'again', id: 1.5 }, undefined],
      [{ t: 'version', id: 7, min: 1 }, undefined], [{ t: 'keys', kids: 'all' }, undefined], [{ t: 'acted', n: 1 }, undefined],
      [{ t: 'new word' }, undefined], [{ t: 'constructor' }, undefined], [[], undefined], [null, undefined], ['keep', undefined],
    ];
    for (const [given, read] of said) expect([given, readControl(JSON.stringify(given))]).toEqual([given, read]);
    expect(readControl('{')).toBeUndefined();
  });
});

describe('a proof', () => {
  const [host, nonce] = ['relay.example.com', 'nonce'];

  it('holds for its key, relay, room and challenge only', async () => {
    const mine = new Identity();
    const { room } = mine;
    const good = mine.proof(host, nonce);
    const check = (text: string, changed = {}) => provesRoom({ host, room, nonce, ...changed }, text);
    expect(await check(JSON.stringify(good))).toBe(true);
    expect(await check(JSON.stringify(good), { host: 'relay.example.com:8443' })).toBe(false);
    expect(await check(JSON.stringify(good), { nonce: 'other' })).toBe(false);
    expect(await check(JSON.stringify(good), { room: new Identity().room })).toBe(false);
    expect(await check(JSON.stringify({ ...good, key: new Identity().key }))).toBe(false);
    // Signed correctly for this room, by somebody the room is not named after.
    expect(await check(JSON.stringify(new Identity().proof(host, nonce, room)))).toBe(false);
    expect(await check(JSON.stringify({ ...good, sig: randomBytes(64).toString('base64url') }))).toBe(false);
  });

  it('is refused without an error, whatever it is made of', async () => {
    const mine = new Identity();
    const good = mine.proof(host, nonce);
    // A room may be named after bytes that are no key at all.
    const { createHash } = await import('node:crypto');
    const noKey = Buffer.alloc(32, 0xff);
    const itsRoom = createHash('sha256').update(noKey).digest().subarray(0, 16).toString('base64url');
    const given: unknown[] = [
      '', '{', 'null', '[]', '{"t":"proof"}', JSON.stringify({ ...good, t: 'keep' }), JSON.stringify({ ...good, key: '*' }),
      JSON.stringify({ ...good, key: 'AAAA' }), JSON.stringify({ ...good, sig: 'AAAA' }), JSON.stringify({ ...good, sig: 7 }),
      JSON.stringify({ ...good, key: noKey.toString('base64url') }),
    ];
    for (const text of given) {
      expect([text, await provesRoom({ host, room: mine.room, nonce }, text as string)]).toEqual([text, false]);
      expect([text, await provesRoom({ host, room: itsRoom, nonce }, text as string)]).toEqual([text, false]);
    }
  });
});

describe('text', () => {
  it('writes and reads base64url like everyone else', () => {
    for (let length = 0; length < 70; length++) {
      const bytes = randomBytes(length);
      expect(toBase64Url(bytes)).toBe(bytes.toString('base64url'));
      expect(Buffer.from(fromBase64Url(bytes.toString('base64url'))!).equals(bytes)).toBe(true);
    }
    expect(['a', 'a b', 'a+b/', 'aa=='].map(fromBase64Url)).toEqual([undefined, undefined, undefined, undefined]);
  });
});

describe('the counters', () => {
  it('have a word and a class of traffic, and no field for more', () => {
    const counts = { writeDataPoint: vi.fn() };
    count(counts, 'failed');
    count(counts, 'device.left', trafficOf(20 * MB));
    expect(counts.writeDataPoint.mock.calls).toEqual([
      [{ indexes: ['failed'], blobs: [] }],
      [{ indexes: ['device.left'], blobs: ['under 64 MB'] }],
    ]);
    expect([0, MB - 1, MB, 16 * MB, 64 * MB].map(trafficOf)).toEqual(['under 1 MB', 'under 1 MB', 'under 16 MB', 'under 64 MB', 'more']);
  });

  it('are the only thing written down: no file logs, and only one counts', () => {
    const folder = fileURLToPath(new URL('../src/', import.meta.url));
    const files = readdirSync(folder).map((name) => ({ name, text: readFileSync(folder + name, 'utf8') }));
    console.log(`Looked for logging in ${files.length} source files`);
    expect(files.length).toBeGreaterThan(10);
    // A call, not the word: one comment explains why there is none.
    expect(files.filter(({ text }) => /console\s*[.[]/.test(text)).map(({ name }) => name)).toEqual([]);
    expect(files.filter(({ text }) => text.includes('writeDataPoint')).map(({ name }) => name)).toEqual(['observe.ts']);
  });
});
