import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Refused, type Params } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../test/home';
import { Uploads } from './uploads';

const DAY = 24 * 60 * 60 * 1000;
const part = (at: number, text: string, more: Partial<Params<'upload'>> = {}): Params<'upload'> => ({
  id: 'one', name: 'a.txt', mime: 'text/plain', size: 6, at, data: Buffer.from(text).toString('base64'), ...more,
});
const why = async (work: () => unknown): Promise<string> => {
  try {
    await work();
    return 'fine';
  } catch (error) {
    return error instanceof Refused ? error.why.say : String(error);
  }
};

describe('a file on its way to an Agent', () => {
  it('arrives in parts, goes on after a restart, and takes each part once', async () => {
    const home = temporaryHome();
    let uploads = new Uploads(home, () => []);
    expect(uploads.put('phone', part(0, 'abc'))).toEqual({ have: 3 });
    expect(uploads.put('phone', part(0, 'abc'))).toEqual({ have: 3 });
    expect(uploads.put('phone', part(5, 'f'))).toEqual({ have: 3 });
    expect(await why(() => uploads.load('phone', 'one'))).toBe('error.uploadGone');
    uploads = new Uploads(home, () => []);
    expect(uploads.put('phone', part(0, ''))).toEqual({ have: 3 });
    expect(uploads.put('phone', part(3, 'def'))).toEqual({ have: 6 });
    expect(uploads.put('phone', part(3, 'def'))).toEqual({ have: 6 });
    expect(Buffer.from(await uploads.load('phone', 'one')).toString()).toBe('abcdef');
    expect(uploads.size('phone', 'one')).toBe(6);
  });

  it('belongs to the device that sent it, whatever another one calls its own', async () => {
    const uploads = new Uploads(temporaryHome(), () => []);
    uploads.put('phone', part(0, 'abcdef'));
    expect(await why(() => uploads.load('tablet', 'one'))).toBe('error.uploadGone');
    expect(uploads.size('tablet', 'one')).toBeUndefined();
    uploads.put('tablet', part(0, 'uvwxyz'));
    expect(Buffer.from(await uploads.load('phone', 'one')).toString()).toBe('abcdef');
  });

  it('has a name that leads nowhere else', () => {
    const home = temporaryHome();
    const uploads = new Uploads(home, () => []);
    for (const id of ['../../devices.json', '/etc/passwd', 'a\0b', '..', 'C:\\a']) uploads.put('phone', part(0, 'abcdef', { id }));
    expect(readdirSync(home)).toEqual(['uploads']);
    expect(readdirSync(join(home, 'uploads')).every((name) => /^[0-9a-f]{64}$/.test(name))).toBe(true);
    expect(readdirSync(join(home, 'uploads'))).toHaveLength(5);
  });

  it('is refused when it is too large, longer than it said, or no file at all', async () => {
    const uploads = new Uploads(temporaryHome(), () => []);
    expect(await why(() => uploads.put('phone', part(0, 'a', { size: 101 * 1024 * 1024 })))).toBe('error.tooLarge');
    expect(await why(() => uploads.put('phone', part(0, 'abcdefg')))).toBe('error.other');
    for (const bad of [{ id: '' }, { id: 7 }, { size: -1 }, { size: 1.5 }, { size: '6' }, { data: null }]) {
      expect(await why(() => uploads.put('phone', part(0, 'a', bad as object))), JSON.stringify(bad)).toBe('error.other');
    }
    expect(uploads.put('phone', part(0, '', { size: 0 }))).toEqual({ have: 0 });
    expect(await uploads.load('phone', 'one')).toHaveLength(0);
  });

  it('stays for a day, and for as long as a message names it', async () => {
    let time = Date.now();
    const waiting = [{ device: 'phone', files: [{ name: 'a.txt', mime: 'text/plain', upload: 'one' }] }];
    const uploads = new Uploads(temporaryHome(), () => waiting, () => time);
    for (const id of ['one', 'two']) uploads.put('phone', part(0, 'abcdef', { id }));
    uploads.put('phone', part(0, 'abc', { id: 'half' }));
    const there = async (): Promise<boolean[]> => {
      uploads.put('phone', part(0, 'abcdef', { id: `new ${time}` }));
      return Promise.all(['one', 'two'].map(async (id) => (await why(() => uploads.load('phone', id))) === 'fine'));
    };
    time += DAY - 60_000;
    expect(await there()).toEqual([true, true]);
    time += DAY;
    expect(await there()).toEqual([true, false]);
    expect(uploads.put('phone', part(0, '', { id: 'half' }))).toEqual({ have: 0 });
    waiting.length = 0;
    time += 1;
    expect(await there()).toEqual([false, false]);
  });
});
