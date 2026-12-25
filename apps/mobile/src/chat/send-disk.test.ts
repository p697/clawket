import { sendDisk } from './send-disk';

// Real files. Replacing one removes the old one first, as both systems do.
jest.mock('expo-file-system', () => {
  const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clawket-sends-'));
  const local = (uri: string) => uri.replace(/^file:\/\//, '');
  class Entry {
    path: string;
    constructor(...parts: Array<string | Entry>) { this.path = path.join(...parts.map(part => typeof part === 'string' ? local(part) : part.path)); }
    get uri() { return `file://${this.path}`; }
    get name() { return path.basename(this.path); }
    get exists() { return fs.existsSync(this.path); }
    delete() { if (!this.exists) throw new Error('path does not exist'); fs.rmSync(this.path, { recursive: true }); }
  }
  class File extends Entry {
    write(text: string, options?: { encoding?: 'base64' }) { fs.writeFileSync(this.path, text, options?.encoding ?? 'utf8'); }
    textSync() { return fs.readFileSync(this.path, 'utf8'); }
    private to(other: Entry, overwrite?: boolean) {
      if (other.exists && !overwrite) throw new Error('exists');
      if (other.exists) fs.rmSync(other.path);
      if (state.killed) throw new Error('killed');
    }
    moveSync(other: Entry, options?: { overwrite?: boolean }) { this.to(other, options?.overwrite); fs.renameSync(this.path, other.path); }
    async copy(other: Entry, options?: { overwrite?: boolean }) { this.to(other, options?.overwrite); fs.copyFileSync(this.path, other.path); }
  }
  class Directory extends Entry {
    create() { fs.mkdirSync(this.path, { recursive: true }); }
    list() { return fs.readdirSync(this.path).map((name: string) => new File(this, name)); }
  }
  const state = { killed: false, root };
  return { File, Directory, Paths: { document: root }, _state: state };
});
const fs = require('node:fs') as typeof import('node:fs'), path = require('node:path') as typeof import('node:path');
const state = jest.requireMock('expo-file-system')._state as { killed: boolean; root: string };
const folder = path.join(state.root, 'client', 'sends');

afterEach(() => { state.killed = false; fs.rmSync(path.join(state.root, 'client'), { recursive: true, force: true }); });
afterAll(() => { fs.rmSync(state.root, { recursive: true, force: true }); });

it('replaces the file of a source and removes everything of it', () => {
  expect(sendDisk.read('ca')).toBeNull();
  sendDisk.write('ca', 'one');
  sendDisk.write('ca', 'two');
  sendDisk.write('cb', 'other');
  expect(fs.readdirSync(folder).sort()).toEqual(['ca.json', 'cb.json']);
  expect(sendDisk.read('ca')).toBe('two');
  sendDisk.remove('ca');
  sendDisk.remove('ca');
  expect([sendDisk.read('ca'), sendDisk.read('cb')]).toEqual([null, 'other']);
});

it('finds the new text when it was killed between removing the old file and renaming the new one', () => {
  sendDisk.write('ca', 'old');
  state.killed = true;
  expect(() => sendDisk.write('ca', 'new')).toThrow('killed');
  state.killed = false;
  expect(fs.readdirSync(folder)).toEqual(['ca.tmp']);
  expect(sendDisk.read('ca')).toBe('new');
  expect(fs.readdirSync(folder)).toEqual(['ca.json']);
});

it('ignores an unfinished new text while the old file is there', () => {
  sendDisk.write('ca', 'old');
  fs.writeFileSync(path.join(folder, 'ca.tmp'), '{"v":1,"que');
  expect(sendDisk.read('ca')).toBe('old');
});

it('keeps attachments as files of the source: a copy, or the bytes when the original is gone', async () => {
  const original = path.join(state.root, 'picked.jpg');
  fs.writeFileSync(original, 'pixels');
  await sendDisk.keep('ca', 'm-0.jpg', { uri: `file://${original}`, base64: '', mimeType: 'image/jpeg' });
  await sendDisk.keep('ca', 'm-1.pdf', { uri: 'file:///gone.pdf', base64: Buffer.from('pages').toString('base64'), mimeType: 'application/pdf' });
  await expect(sendDisk.keep('ca', 'm-2.jpg', { uri: 'file:///gone.jpg', base64: '', mimeType: 'image/jpeg' })).rejects.toThrow();
  fs.rmSync(original);
  expect(sendDisk.names('ca').sort()).toEqual(['m-0.jpg', 'm-1.pdf']);
  expect(sendDisk.names('ca').sort().map(name => fs.readFileSync(sendDisk.uriOf('ca', name).replace('file://', ''), 'utf8'))).toEqual(['pixels', 'pages']);
  sendDisk.drop('ca', 'm-0.jpg');
  sendDisk.drop('ca', 'm-0.jpg');
  expect(sendDisk.names('ca')).toEqual(['m-1.pdf']);
  expect(sendDisk.names('cb')).toEqual([]);
  sendDisk.remove('ca');
  expect(fs.readdirSync(folder)).toEqual([]);
});
