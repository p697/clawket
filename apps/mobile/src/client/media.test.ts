import type { FromHost, Up } from '@clawket/inbox';
import { flush } from '../connection/__fixtures__/live-connections';
import { importShare, keepPictures, part, paste, pick, picture, resetPictures, transfers } from './media';
import { MediaActions } from './media-actions';

const mockFiles = new Map<string, string>();
const mockShare = jest.fn(async () => undefined);
const mockLibrary = jest.fn();
const mockCamera = jest.fn();
const mockPermission = jest.fn();
const mockDocument = jest.fn();
const mockClipboardImage = jest.fn();
const mockClipboardText = jest.fn();
const mockManipulate = jest.fn();
jest.mock('expo-file-system', () => {
  class Entry {
    uri: string;
    constructor(...parts: (Entry | string)[]) { this.uri = parts.map((s) => typeof s === 'string' ? s : s.uri).join('/'); }
    get name() { return this.uri.split('/').pop(); }
    get exists() { return mockFiles.has(this.uri) || this.list().length > 0; }
    get size() { return mockFiles.get(this.uri)?.length ?? 0; }
    create() {}
    list() { return [...mockFiles.keys()].filter((s) => s.startsWith(this.uri + '/')).map((s) => new Entry(s)); }
    delete() { mockFiles.delete(this.uri); this.list().forEach((f) => mockFiles.delete(f.uri)); }
    write(value: string, options?: { encoding: string }) {
      mockFiles.set(this.uri, options?.encoding === 'base64' ? atob(value) : value);
    }
    textSync() { return mockFiles.get(this.uri)!; }
    async base64() { return btoa(this.textSync()); }
    async copy(destination: Entry) { destination.write(this.textSync()); }
    open() {
      const file = this;
      return {
        offset: 0,
        readBytes(n: number) { return Uint8Array.from(file.textSync().slice(this.offset, this.offset + n), (c) => c.charCodeAt(0)); },
        writeBytes(b: Uint8Array) { file.write((file.textSync() ?? '').slice(0, this.offset) + String.fromCharCode(...b)); },
        close() {},
      };
    }
  }
  return { Paths: { document: 'own', cache: 'temp' }, File: Entry, Directory: Entry, FileMode: { ReadOnly: 'read' } };
});
jest.mock('expo-document-picker', () => ({ getDocumentAsync: (...args: unknown[]) => mockDocument(...args) }));
jest.mock('expo-image-picker', () => ({
  requestCameraPermissionsAsync: () => mockPermission(),
  launchCameraAsync: () => mockCamera(),
  launchImageLibraryAsync: (...args: unknown[]) => mockLibrary(...args),
}));
jest.mock('expo-image-manipulator', () => ({ SaveFormat: { JPEG: 'jpeg' }, manipulateAsync: () => mockManipulate() }));
jest.mock('expo-clipboard', () => ({
  hasImageAsync: () => mockClipboardImage() !== null,
  getImageAsync: () => mockClipboardImage(),
  getStringAsync: () => mockClipboardText(),
}));
jest.mock('expo-sharing', () => ({ shareAsync: (...args: []) => mockShare(...args) }));

const base = { v: 1, run: 'one' } as const;
const photo = { ...base, t: 'pick', max: 20, from: 'library', ask: '1' } as const;
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB';
const gallery = { canceled: false, assets: [{ uri: 'picker', base64: png, width: 1, height: 1, mimeType: 'image/jpeg' }] };
const previousCrypto = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
beforeAll(() => Object.defineProperty(globalThis, 'crypto', { configurable: true, value: require('node:crypto').webcrypto }));
afterAll(() => {
  if (previousCrypto) Object.defineProperty(globalThis, 'crypto', previousCrypto);
  else Reflect.deleteProperty(globalThis, 'crypto');
});
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  mockFiles.clear();
  mockLibrary.mockResolvedValue(gallery);
  mockManipulate.mockResolvedValue({ uri: 'thumb', base64: 'YWJj' });
});
afterEach(() => {
  resetPictures();
  jest.useRealTimers();
});

it('uses the system photo picker, trusts exported bytes and keeps a private copy for a reloaded page', async () => {
  const [pic] = await pick(photo);
  expect(mockLibrary).toHaveBeenCalledWith(expect.objectContaining({ selectionLimit: 6, exif: false }));
  expect(pic).toMatchObject({ mime: 'image/png', thumb: 'data:image/jpeg;base64,YWJj' });
  expect(JSON.stringify(pic)).not.toContain('picker');
  expect(part(pic!.id, 3, 3)).toEqual({ data: png.slice(4, 8), more: true });
  expect(await picture(pic!.id).read()).toBe(png);
  expect(() => part('../secrets', 0, 1)).toThrow();
  resetPictures();
  expect(() => picture(pic!.id)).toThrow();
});

it('keeps draft and outbox pictures, then cleans up only when both let go', async () => {
  const pics = await pick(photo);
  const id = pics[0]!.id;
  keepPictures({ drafts: { new: { text: '', pics } }, outbox: [] });
  jest.advanceTimersByTime(12_000);
  expect(await picture(id).read()).toBe(png);
  keepPictures({ drafts: {}, outbox: [{ nonce: 'one', text: '', pics, state: 'unsure', at: 1 }] });
  jest.advanceTimersByTime(12_000);
  expect(await picture(id).read()).toBe(png);
  keepPictures({ drafts: {}, outbox: [] });
  keepPictures(null);
  jest.advanceTimersByTime(12_000);
  expect(await picture(id).read()).toBe(png);
  keepPictures({ drafts: {}, outbox: [] });
  jest.advanceTimersByTime(12_000);
  expect(() => picture(id)).toThrow();
});

it('distinguishes cancellation and denied permission and never opens the camera without permission', async () => {
  mockPermission.mockResolvedValueOnce({ granted: false });
  await expect(pick({ ...photo, from: 'camera' })).rejects.toMatchObject({ code: 'denied' });
  expect(mockCamera).not.toHaveBeenCalled();
  mockLibrary.mockResolvedValueOnce({ canceled: true });
  await expect(pick(photo)).rejects.toMatchObject({ code: 'cancelled' });
  expect(mockFiles.size).toBe(0);
});

it('keeps the original document as the system picker releases its own temporary copy', async () => {
  mockFiles.set('chooser', 'pdf');
  mockDocument.mockResolvedValueOnce({ assets: [{ uri: 'chooser', name: '../notes.pdf', mimeType: 'application/pdf' }] });
  const [one] = await pick({ ...photo, from: 'files' });
  mockFiles.delete('chooser');
  expect(one!.name).not.toMatch(/\//);
  expect(part(one!.id, 0, 10)).toEqual({ data: btoa('pdf'), more: false });
});

it('reads pasted text or pixels only on demand', async () => {
  expect(mockClipboardImage).not.toHaveBeenCalled();
  mockClipboardImage.mockReturnValue(null);
  mockClipboardText.mockReturnValue('hello');
  expect(await paste()).toEqual({ text: 'hello', pics: [] });
  mockClipboardImage.mockReturnValue({ data: 'data:image/png;base64,' + png, size: { width: 1, height: 1 } });
  expect(await paste()).toMatchObject({ pics: [{ mime: 'image/png', size: atob(png).length }] });
  expect(mockClipboardText).toHaveBeenCalledTimes(1);
});

it('never forwards an old picker answer to a page reusing the ask number', async () => {
  const actions = new MediaActions();
  const messages: FromHost[] = [];
  const send = (m: FromHost) => messages.push(m);
  let release!: () => void;
  mockLibrary.mockReturnValueOnce(new Promise((done) => { release = () => done(gallery); }));
  actions.receive(photo, send);
  actions.reset();
  actions.receive({ ...photo, run: 'two' }, send);
  release();
  await flush(40);
  expect(messages).toEqual([{ t: 'answer', ask: '1', ok: false, code: 'busy' }]);
});

it('hands a complete file to the OS in order, with no directory from its name', async () => {
  const files = transfers();
  const start: Extract<Up, { t: 'file' }> = {
    ...base, t: 'file', id: '1', at: 0, data: btoa('one'), more: true, name: '../file.pdf', mime: 'application/pdf', then: 'save',
  };
  await files.put(start);
  expect(mockShare).not.toHaveBeenCalled();
  await files.put({ ...start, at: 3, data: btoa('two'), more: false });
  expect(mockShare).toHaveBeenCalledWith(expect.stringMatching(/^temp\/clawket-shares\/[0-9a-f]{32}\/[^/]+.pdf$/), { mimeType: start.mime });
  expect([...mockFiles.values()]).toContain('onetwo');
});

it('copies the whole share without handing out its location or consuming the original', async () => {
  const file = { uri: 'saved/doc', mimeType: 'text/plain', name: 'notes.txt', size: 3 };
  mockFiles.set(file.uri, 'abc');
  await expect(importShare([file, { ...file, uri: 'missing' }])).rejects.toThrow();
  expect([...mockFiles.keys()].filter(key => key.includes('/client/pics/'))).toEqual([]);
  const [pic] = await importShare([file]);
  expect(JSON.stringify(pic)).not.toContain(file.uri);
  expect(mockFiles.get(file.uri)).toBe('abc');
  mockFiles.delete(file.uri);
  expect(await picture(pic!.id).read()).toBe('YWJj');
});
