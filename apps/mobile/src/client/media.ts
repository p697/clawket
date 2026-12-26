import { normalizeAttachmentMimeType } from '@clawket/agent-protocol';
import { imagePayloadMimeType, mimeOf, Refused, type Answers, type Kept, type Pic, type Up } from '@clawket/inbox';
import * as Clipboard from 'expo-clipboard';
import * as Documents from 'expo-document-picker';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as Images from 'expo-image-picker';
import * as Manipulator from 'expo-image-manipulator';
import * as Sharing from 'expo-sharing';
import type { IncomingShare } from '../services/incoming-share';
import { MAX_IMAGES } from '../chat/constants';
import { preparePendingImagesForSend } from '../chat/preparePendingImagesForSend';
import { PASTED_ATTACHMENT_MAX_RAW_BYTES } from '../chat/preparePastedAttachments';
import { base64, keptPictures, MAX_FILE, type Picture, range, safeName, Transfer, validId } from './picture-files';

const folder = () => new Directory(Paths.document, 'client', 'pics');
const shares = () => new Directory(Paths.cache, 'clawket-shares');
const makeId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
const temporary = new Set<string>();
const gone = () => new Refused({ say: 'file.gone' });
const tooLarge = () => new Refused({ say: 'error.tooLarge' });
function remove(f: Directory | File) {
  try { if (f.exists) f.delete(); } catch { /* Retry at next launch. */ }
}

function open(id: string) {
  if (!validId(id)) throw gone();
  const file = new File(folder(), id);
  const meta = new File(folder(), id + '.json');
  try {
    if (!file.exists || !meta.exists || meta.size > 4096) throw gone();
    const info = JSON.parse(meta.textSync()) as Pic;
    if (info.id !== id || typeof info.name !== 'string' || typeof info.mime !== 'string' ||
        info.size !== file.size || info.size <= 0 || info.size > MAX_FILE) throw gone();
    return { file, info };
  } catch { throw gone(); }
}

export function picture(id: string): Picture {
  const { file, info } = open(id);
  return { info, read: () => file.base64() };
}

export function part(id: string, at: number, n: number): Answers['pic'] {
  const { file, info } = open(id);
  const { count, more } = range(info.size, at, n);
  const handle = file.open(FileMode.ReadOnly);
  try {
    handle.offset = at;
    const bytes = handle.readBytes(count);
    if (bytes.length !== count) throw gone();
    return { data: base64(bytes), more };
  } finally { handle.close(); }
}

type KeptPics = Pick<Kept, 'drafts' | 'outbox'>;
let sweep: ReturnType<typeof setTimeout> | undefined;
let revision = 0;

/** Allow a draft to move into the outbox (and back) in separate messages. The native queue keeps its own copies. */
export function keepPictures(kept: KeptPics | null) {
  clearTimeout(sweep);
  if (!kept) return;
  sweep = setTimeout(() => {
    const used = keptPictures(kept);
    try {
      if (!folder().exists) return;
      for (const entry of folder().list()) {
        const id = entry.name.split('.')[0]!;
        if (validId(id) && !used.has(id) && !temporary.has(id)) remove(entry);
      }
    } catch { /* No change when storage is unavailable. */ }
  }, 10_000);
}

export function resetPictures() {
  ++revision;
  clearTimeout(sweep);
  temporary.clear();
  remove(folder());
  remove(shares());
}

type PickRequest = Extract<Up, { t: 'pick' }>;
type Chosen = { uri?: string; data?: string; mime?: string | null; name?: string | null; width?: number; height?: number };
export class PickerClosed extends Error {
  constructor(readonly code: 'denied' | 'cancelled' | 'busy') { super(code); }
}

async function small(file: File, w?: number, h?: number) {
  try {
    const image = await Manipulator.manipulateAsync(file.uri,
      [{ resize: (w ?? 1) >= (h ?? 1) ? { width: Math.min(144, w || 144) } : { height: Math.min(144, h || 144) } }],
      { compress: 0.68, format: Manipulator.SaveFormat.JPEG, base64: true });
    if (image.uri !== file.uri) remove(new File(image.uri));
    if (image.base64 && image.base64.length < 40 * 1024 - 32) return 'data:image/jpeg;base64,' + image.base64;
  } catch { /* A missing thumbnail does not prevent sending the file. */ }
  return undefined;
}

async function store(chosen: Chosen, started: number): Promise<Pic> {
  const id = makeId();
  const file = new File(folder(), id);
  const meta = new File(folder(), id + '.json');
  if (started !== revision) throw gone();
  folder().create({ intermediates: true, idempotent: true });
  temporary.add(id);
  try {
    let w = chosen.width;
    let h = chosen.height;
    let mime = normalizeAttachmentMimeType(chosen.mime, mimeOf(chosen.name ?? ''));
    if (chosen.data) {
      mime = imagePayloadMimeType(chosen.data) ?? mime;
      file.write(chosen.data, { encoding: 'base64' });
    } else if (chosen.uri) {
      const input = new File(chosen.uri);
      if (input.size > MAX_FILE) throw tooLarge();
      await input.copy(file);
    } else throw gone();
    if (started !== revision || !file.exists || !file.size) throw gone();
    if (file.size > MAX_FILE) throw tooLarge();
    const isPhoto = mime.startsWith('image/');
    if (isPhoto && file.size > 25 * 1024 * 1024 && mime !== 'image/gif') throw tooLarge();
    if (isPhoto && mime !== 'image/gif' && file.size > 2 * 1024 * 1024) {
      const { images } = await preparePendingImagesForSend([{
        uri: file.uri, base64: '', mimeType: mime, width: w, height: h,
      }]);
      const compressed = images[0]!;
      if (started !== revision) throw gone();
      if (compressed.uri !== file.uri && compressed.base64) {
        file.write(compressed.base64, { encoding: 'base64' });
        mime = compressed.mimeType;
        w = compressed.width;
        h = compressed.height;
        remove(new File(compressed.uri));
      }
    }
    const thumb = isPhoto ? await small(file, w, h) : undefined;
    if (started !== revision) throw gone();
    const extension = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1] || 'bin';
    const name = safeName(chosen.name || 'image.' + extension);
    const info: Pic = { id, name, mime, size: file.size, ...(w && h ? { w, h } : {}) };
    meta.write(JSON.stringify(info));
    return thumb ? { ...info, thumb } : info;
  } catch (error) {
    remove(file);
    remove(meta);
    throw error;
  } finally { setTimeout(() => temporary.delete(id), 10_000); }
}

export async function pick({ from, max }: PickRequest): Promise<Pic[]> {
  const started = revision;
  if (!Number.isSafeInteger(max) || max <= 0) throw new PickerClosed('denied');
  const count = Math.min(max, MAX_IMAGES);
  const chosen: Chosen[] = [];
  if (from === 'files') {
    const result = await Documents.getDocumentAsync({ copyToCacheDirectory: true, multiple: count > 1 });
    if (result.canceled) throw new PickerClosed('cancelled');
    if (result.assets.length > count) throw tooLarge();
    for (const f of result.assets) chosen.push({ uri: f.uri, name: f.name, mime: f.mimeType });
  } else {
    if (from === 'camera' && !(await Images.requestCameraPermissionsAsync()).granted) throw new PickerClosed('denied');
    if (started !== revision) throw new PickerClosed('cancelled');
    const options: Images.ImagePickerOptions = { mediaTypes: ['images'], exif: false, base64: true, quality: 0.8 };
    const result = from === 'camera' ? await Images.launchCameraAsync(options) :
      await Images.launchImageLibraryAsync({ ...options, allowsMultipleSelection: count > 1, selectionLimit: count });
    if (result.canceled) throw new PickerClosed('cancelled');
    for (const f of result.assets.slice(0, count)) {
      chosen.push({ uri: f.uri, data: f.base64 ?? undefined, mime: f.mimeType ?? 'image/jpeg', width: f.width, height: f.height });
    }
  }
  return storedFiles(chosen, started);
}

/** Copy only app-owned incoming files. A page cannot supply a path or consume the saved share. */
export function importShare(files: IncomingShare['files']): Promise<Pic[]> {
  return storedFiles(files.map(({ uri, mimeType, name }) => ({ uri, mime: mimeType, name })), revision);
}

async function storedFiles(chosen: Chosen[], started: number) {
  if (chosen.length > MAX_IMAGES) throw tooLarge();
  const pics: Pic[] = [];
  try {
    for (const f of chosen) pics.push(await store(f, started));
    return pics;
  } catch (error) {
    for (const { id } of pics) {
      remove(new File(folder(), id));
      remove(new File(folder(), id + '.json'));
    }
    throw error;
  }
}

/** Only a paste action from the page may read the clipboard. */
export async function paste(): Promise<Answers['paste']> {
  const started = revision;
  const image = await Clipboard.hasImageAsync() ? await Clipboard.getImageAsync({ format: 'png' }) : null;
  if (!image) return { text: await Clipboard.getStringAsync(), pics: [] };
  const data = image.data.slice(image.data.indexOf(',') + 1);
  if (data.length > 4 * Math.ceil(PASTED_ATTACHMENT_MAX_RAW_BYTES / 3)) throw tooLarge();
  return { pics: [await store({ data, mime: 'image/png', ...image.size }, started)] };
}

let cleaned = false;
export function transfers() {
  return new Transfer((name, mime) => {
    if (!cleaned) {
      remove(shares());
      cleaned = true;
    }
    const dir = new Directory(shares(), makeId());
    dir.create({ intermediates: true });
    const file = new File(dir, name);
    file.create();
    return {
      append(bytes) {
        const handle = file.open();
        try {
          handle.offset = file.size;
          handle.writeBytes(bytes);
        } finally { handle.close(); }
      },
      remove: () => remove(dir),
      // Keep the copy available to the chosen app until the next process starts.
      show: () => Sharing.shareAsync(file.uri, { mimeType: mime }),
    };
  });
}
