import { linkSync, mkdirSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused, type Img } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { temporaryHome } from '../test/home';
import type { Attachment } from './backend';
import { Lane } from './lane';
import type { Found } from './list';
import { LocalShelf } from './local-shelf';
import { Thumbs } from './thumbs';
import { Uploads } from './uploads';

/** 3 × 2 pixels, as far as anybody has to read. */
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), Buffer.from([0, 0, 0, 3, 0, 0, 0, 2]), Buffer.alloc(40)]);
const isMac = process.platform === 'darwin';

function world() {
  const user = temporaryHome();
  const home = join(user, '.clawket', 'engine');
  const work = join(user, 'work');
  for (const folder of [home, work, join(user, '.ssh'), join(user, '.codex')]) mkdirSync(folder, { recursive: true });
  const file = (path: string, data: string | Buffer = 'words'): string => {
    writeFileSync(join(user, path), data);
    return join(user, path);
  };
  const opened: string[] = [];
  const drawn: string[] = [];
  const uploads = new Uploads(home, () => []);
  const shelf = new LocalShelf({
    home, user, uploads,
    thumbs: new Thumbs(home, async (path) => {
      drawn.push(path);
      return { jpeg: Buffer.from('small') };
    }),
    open: async (path, how) => {
      opened.push(`${how} ${path.slice(path.lastIndexOf('/') + 1)}`);
      return true;
    },
  });
  const backend = new FakeBackend();
  const lane = new Lane(backend, () => {}, () => {});
  const found = (session = 'a'): Found => ({ key: `codex:${session}`, session, lane, row: { session, title: '', at: 1, holding: {}, folder: work } });
  const put = (path: string, session?: string): Img | undefined => shelf.desk(found(session)).put(path);
  const words = async (ref: string): Promise<string> => Buffer.from((await shelf.read(ref, { at: 0, n: 1000 })).data).toString();
  const why = async (work: Promise<unknown>): Promise<string> => {
    try {
      return `answered ${JSON.stringify(await work)}`;
    } catch (error) {
      return error instanceof Refused ? error.why.say : String(error);
    }
  };
  return { user, home, work, file, opened, drawn, uploads, shelf, backend, found, put, words, why };
}

describe('a file that a text names', () => {
  it('is found the way Agents write it', () => {
    const { file, put, user } = world();
    file('work/main.ts');
    file('work/a#b.md');
    file('top.md');
    for (const path of ['main.ts', './main.ts', 'main.ts:12', 'main.ts:12:4', 'main.ts:12-20', 'main.ts#L12', join(user, 'work/main.ts')]) {
      expect(put(path), path).toMatchObject({ name: 'main.ts', image: false, kind: 'text', size: 5, ref: expect.stringMatching(/^f_/) });
    }
    expect(put('a#b.md')).toMatchObject({ name: 'a#b.md' });
    expect(put('~/top.md')).toMatchObject({ name: 'top.md' });
    expect(put('../work')).toMatchObject({ name: 'work', kind: 'folder' });
  });

  it('is said to be gone only where a path must mean a file, and never looked for on another computer', () => {
    const { put, user } = world();
    expect(put('/Users/nobody/there.png')).toEqual({ name: 'there.png', image: true, kind: 'image', gone: 'gone' });
    expect(put('~/there.md')).toMatchObject({ gone: 'gone' });
    for (const path of ['docs/page', '/docs/page', '//server/share/a.txt', '\\\\server\\share\\a.txt', `${user}\0`]) expect(put(path), path).toBeUndefined();
  });

  it('is no key and no login, under any name, through any link, and whatever it calls itself', async () => {
    const { file, put, user, work, shelf, why } = world();
    file('.ssh/id_rsa');
    file('.codex/auth.json');
    file('.clawket/engine/owner.token');
    file('work/.env');
    file('work/notes.txt', `-----BEGIN OPENSSH PRIVATE KEY-----\n${'x'.repeat(90)}`);
    symlinkSync(join(user, '.ssh/id_rsa'), join(work, 'innocent.txt'));
    symlinkSync(join(user, '.ssh'), join(work, 'folder'));
    symlinkSync(join(user, 'work'), join(user, '.gnupg'));
    file('work/open.txt');
    const named = ['~/.ssh/id_rsa', '../.ssh/id_rsa', '~/.codex/auth.json', '~/.clawket/engine/owner.token', '.env', 'notes.txt', 'innocent.txt', 'folder/id_rsa', '~/.gnupg/open.txt'];
    for (const path of named) expect(put(path), path).toEqual({ name: path.split('/').at(-1), image: false, gone: 'secret' });

    // Checked at every read, because the way to a file can change after it was named.
    const { ref } = put('open.txt')!;
    rmSync(join(work, 'open.txt'));
    symlinkSync(join(user, '.ssh/id_rsa'), join(work, 'open.txt'));
    expect(await why(shelf.read(ref!, { at: 0, n: 10 }))).toBe('file.secret');
    expect(await why(shelf.show({ ref: ref!, how: 'open' }))).toBe('file.secret');
    console.log(`${named.length} ways to a secret`);
  });

  it('is read in pieces, and only as it was when it was named', async () => {
    const { file, put, shelf, words, why } = world();
    const path = file('work/one.txt', '0123456789');
    const { ref } = put('one.txt')!;
    expect(await shelf.read(ref!, { at: 2, n: 3 })).toEqual({ data: Buffer.from('234'), name: 'one.txt', mime: 'text/plain', size: 10 });
    expect((await shelf.read(ref!, { at: 8, n: 100 })).data).toEqual(Buffer.from('89'));
    expect((await shelf.read(ref!, { at: 50, n: 100 })).data).toHaveLength(0);
    utimesSync(path, new Date(1), new Date(1));
    expect(await why(shelf.read(ref!, { at: 0, n: 3 }))).toBe('file.changed');
    const next = put('one.txt')!.ref!;
    expect(next).not.toBe(ref);
    expect(await words(next)).toBe('0123456789');
    renameSync(path, `${path}.old`);
    expect(await why(shelf.read(next, { at: 0, n: 3 }))).toBe('file.gone');
    // Another file under the same name, time and size is caught by nothing but its content, and that is what is asked for.
    expect(await why(shelf.read('f_made-up', { at: 0, n: 3 }))).toBe('file.gone');
  });

  it('is not a folder and not the end of a pipe', async () => {
    const { put, shelf, why, user } = world();
    const { ref } = put(join(user, 'work'))!;
    expect(await why(shelf.read(ref!, { at: 0, n: 3 }))).toBe('file.notFile');
    if (process.platform !== 'win32') expect(put('/dev/null')).toBeUndefined();
  });

  it('belongs to one conversation, under a name that a new engine gives it again', () => {
    const { file, put, shelf, home, user, uploads, found } = world();
    file('work/one.txt');
    const [one, two] = [put('one.txt', 'a')!.ref!, put('one.txt', 'b')!.ref!];
    expect(one).not.toBe(two);
    expect([shelf.owner(one), shelf.owner(two), shelf.owner('f_other')]).toEqual(['codex:a', 'codex:b', undefined]);
    const later = new LocalShelf({ home, user, uploads });
    expect(later.owner(one)).toBeUndefined();
    expect(later.desk(found()).put('one.txt')!.ref).toBe(one);
  });

  it('says how large a picture is before it is there, and shows a small one of a large one', async () => {
    const { file, put, shelf, drawn } = world();
    file('work/a.png', PNG);
    file('work/large.png', Buffer.concat([PNG, Buffer.alloc(500_000)]));
    file('work/a.heic', PNG);
    expect(put('a.png')).toMatchObject({ image: true, kind: 'image', w: 3, h: 2 });
    expect(put('a.png')).not.toHaveProperty('small');
    expect(put('a.heic')).toMatchObject({ odd: true });
    const large = put('large.png')!;
    expect(large.small).toBe(isMac ? true : undefined);
    for (let times = 0; times < 2; times += 1) expect(Buffer.from((await shelf.read(large.ref!, 'small')).data).toString()).toBe('small');
    expect(drawn).toHaveLength(1);
  });

  it('is opened on this computer only when that runs nothing', async () => {
    const { file, put, shelf, opened, work } = world();
    for (const name of ['a.pdf', 'a.png', 'run.command', 'app.exe', 'noend']) file(`work/${name}`);
    for (const name of ['a.pdf', 'a.png', 'run.command', 'app.exe', 'noend']) await shelf.show({ ref: put(name)!.ref!, how: 'open' });
    expect(await shelf.show({ ref: put(work)!.ref!, how: 'open' })).toEqual({ how: 'find' });
    expect(await shelf.show({ ref: put('a.pdf')!.ref!, how: 'find' })).toEqual({ how: 'find' });
    expect(opened).toEqual(['open a.pdf', 'open a.png', 'find run.command', 'find app.exe', 'find noend', 'find work', 'find a.pdf']);
    // Under a name that opens, with a program behind it.
    symlinkSync(join(work, 'run.command'), join(work, 'nice.pdf'));
    await shelf.show({ ref: put('nice.pdf')!.ref!, how: 'open' });
    expect(opened.at(-1)).toBe('find run.command');
  });

  it('is not given when a second name leads to the content of a key', () => {
    const { file, put, work } = world();
    linkSync(file('.ssh/key', '-----BEGIN RSA PRIVATE KEY-----'), join(work, 'hard.txt'));
    expect(put('hard.txt')).toMatchObject({ gone: 'secret' });
  });
});

describe('what a text points to', () => {
  it('is read as the page draws it', () => {
    const { shelf, found } = world();
    const { mentions, path } = shelf.desk(found());
    const text = [
      'See [the file](src/a.ts:12), ![drawn](out.png) and [again](out.png), not `[code](no.txt)`.',
      '<a href="tag.md">as written</a> [b](b%20c.md) [web](https://example.com/x) [pr](https://github.com/a/b/pull/7) [ref][r]',
      '```\n[inside](code.txt)\n```',
      '[r]: ./ref.md',
    ].join('\n\n');
    expect(mentions(text)).toEqual({
      files: [{ path: 'src/a.ts:12', drawn: false }, { path: 'out.png', drawn: true }, { path: 'b c.md', drawn: false }, { path: './ref.md', drawn: false }],
      prs: ['a/b#7'],
    });
    expect(mentions('Nothing to see')).toEqual({ files: [], prs: [] });
    expect([path('file:///a%20b.png'), path('./a.png'), path('https://a.b/c.png')]).toEqual(['/a b.png', './a.png', undefined]);
  });
});

describe('what a message carries', () => {
  const message = (attachments: object[]) => ({ id: 'm1', role: 'user', content: '', timestampMs: 1, attachments }) as never;

  it('is read from the message, from its Agent, or from the disk', async () => {
    const { shelf, found, backend, file, words, why } = world();
    file('work/a.txt');
    const kept: Record<string, Attachment> = { known: { name: 'given.txt', mime: 'text/plain', data: Buffer.from('from the Agent') } };
    Object.assign(backend, { file: async (_session: string, id: string) => kept[id] });
    const data = PNG.toString('base64');
    const files = shelf.carried(found(), message([
      { type: 'image', mimeType: 'image/png', content: data },
      { type: 'image', mimeType: 'image/png', uri: `data:image/png;base64,${data}`, name: 'b.png' },
      { type: 'file', mimeType: 'text/plain', artifactId: 'known', name: 'given.txt' },
      { type: 'file', mimeType: 'text/plain', artifactId: 'lost', name: 'lost.txt' },
      { type: 'file', mimeType: 'text/plain', uri: 'file:///Users/nobody/a.txt' },
      { type: 'image', mimeType: 'image/png', uri: 'https://example.com/a.png', name: 'far.png' },
    ]))!;
    expect(files.map(({ ref: _, ...rest }) => rest)).toEqual([
      { image: true, kind: 'image', size: PNG.length, w: 3, h: 2 },
      { name: 'b.png', image: true, kind: 'image', size: PNG.length, w: 3, h: 2 },
      { name: 'given.txt', image: false, kind: 'text' },
      { name: 'lost.txt', image: false, kind: 'text' },
      { name: 'a.txt', image: false, kind: 'text', gone: 'gone' },
      { name: 'far.png', image: true, kind: 'image', gone: 'gone' },
    ]);
    expect((await shelf.read(files[0]!.ref!, { at: 0, n: 4 })).data).toEqual(PNG.subarray(0, 4));
    expect(await words(files[2]!.ref!)).toBe('from the Agent');
    expect(await why(shelf.read(files[3]!.ref!, { at: 0, n: 1 }))).toBe('file.gone');
    expect(await why(shelf.show({ ref: files[0]!.ref!, how: 'open' }))).toBe('file.notFile');
    expect(files.slice(0, 4).map(({ ref }) => shelf.owner(ref!))).toEqual(Array(4).fill('codex:a'));
    expect(shelf.carried(found(), message([]))).toBeUndefined();
  });

  it('does not fill the memory: the oldest go, and the newest is always there', async () => {
    const { shelf, found, words } = world();
    const large = (letter: string) => ({ type: 'file', mimeType: 'text/plain', name: `${letter}.txt`, content: Buffer.from(letter.repeat(18 * 1024 * 1024)).toString('base64') });
    const refs = ['a', 'b', 'c'].map((letter) => shelf.carried(found(), { ...(message([large(letter)]) as object), id: letter } as never)![0]!.ref!);
    expect(refs.map((ref) => shelf.owner(ref) !== undefined)).toEqual([false, true, true]);
    expect((await words(refs[2]!)).slice(0, 3)).toBe('ccc');
  });
});

describe('what a device sends', () => {
  const upload = { name: 'a.txt', mime: 'text/plain', upload: 'one' };

  it('is read back by whoever sees the message that waits, and loaded for the Agent', async () => {
    const { shelf, words, why } = world();
    expect(shelf.shown('codex:a', 'phone', upload)).toEqual({ name: 'a.txt', image: false, kind: 'text', gone: 'gone' });
    shelf.take('phone', { id: 'one', name: 'a.txt', mime: 'text/plain', size: 3, at: 0, data: Buffer.from('abc').toString('base64') });
    const shown = shelf.shown('codex:a', 'phone', upload);
    expect(shown).toMatchObject({ name: 'a.txt', size: 3 });
    expect(shelf.owner(shown.ref!)).toBe('codex:a');
    expect(await words(shown.ref!)).toBe('abc');
    const inline = shelf.shown('codex:a', 'phone', { name: 'b.txt', mime: 'text/plain', data: Buffer.from('xyz').toString('base64') });
    expect(await words(inline.ref!)).toBe('xyz');
    expect(Buffer.from((await shelf.load('phone', upload)).data).toString()).toBe('abc');
    expect(await why(shelf.load('tablet', upload))).toBe('error.uploadGone');
    expect(await why(shelf.load('phone', { name: 'c', mime: '', pic: 'x' }))).toBe('error.uploadGone');
  });
});

