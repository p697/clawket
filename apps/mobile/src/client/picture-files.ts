import { Refused, type Kept, type Outgoing, type Pic, type Up } from '@clawket/inbox';
import { MAX_IMAGES } from '../chat/constants';
import { PASTED_ATTACHMENT_MAX_RAW_BYTES } from '../chat/preparePastedAttachments';

export const PART = 256 * 1024;
export const MAX_FILE = 100 * 1024 * 1024;
export const validId = (id: string) => /^[a-f0-9]{32}$/.test(id);

export function safeName(raw: string): string {
  const name = raw.normalize('NFC').replace(/[\u0000-\u001f\u007f/\\:?#%\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[.\s]+|[.\s]+$/g, '');
  if (!name) return 'attachment';
  if (Array.from(name).length <= 60) return name;
  const ext = /\.[a-z0-9]{1,10}$/i.exec(name)?.[0] ?? '';
  return Array.from(name.slice(0, name.length - ext.length)).slice(0, 60 - ext.length).join('') + ext;
}

export function keptPictures(kept: Pick<Kept, 'drafts' | 'outbox'>) {
  const keys = new Set<string>();
  for (const item of [...Object.values(kept.drafts), ...kept.outbox]) {
    for (const pic of item.pics ?? []) if (validId(pic.id)) keys.add(pic.id);
  }
  return keys;
}

export function range(size: number, at: number, n: number) {
  if (!Number.isSafeInteger(at) || at < 0 || at >= size || !Number.isSafeInteger(n) || n <= 0 || n > PART) {
    throw new Refused({ say: 'file.other' });
  }
  return { count: Math.min(n, size - at), more: at + n < size };
}

export function base64(data: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i, i + 8192));
  return btoa(binary);
}

/** Only the picker on this phone can grant a file handle. No path or media type comes from page state. */
export type Picture = { info: Pic; read: () => Promise<string> };
export async function forConnection(files: unknown, open: (id: string) => Picture): Promise<Outgoing[]> {
  if (!Array.isArray(files) || files.length > MAX_IMAGES) throw new Refused({ say: 'error.unsupported' });
  let bytes = 0;
  const pictures = files.map((file: unknown) => {
    if (!file || typeof file !== 'object' || !('pic' in file) || typeof file.pic !== 'string' || !validId(file.pic)) {
      throw new Refused({ say: 'file.gone' });
    }
    const picture = open(file.pic);
    bytes += picture.info.size;
    return picture;
  });
  // 3.x carries the whole prompt in one frame, unlike uploads over a link.
  if (bytes > PASTED_ATTACHMENT_MAX_RAW_BYTES) throw new Refused({ say: 'error.tooLarge' });
  const result: Outgoing[] = [];
  for (const { info: { mime, name, size }, read } of pictures) {
    const data = await read().catch(() => undefined);
    if (!data || data.length !== 4 * Math.ceil(size / 3)) throw new Refused({ say: 'file.gone' });
    result.push({ mime, name, data });
  }
  return result;
}

type Fragment = Extract<Up, { t: 'file' }>;
type Writer = { append: (data: Uint8Array) => void; remove: () => void; show: () => Promise<void> };

/** One bounded, ordered handoff at a time. An untrusted name never chooses a directory. */
export class Transfer {
  private expiry?: ReturnType<typeof setTimeout>;
  private current?: { first: Fragment; writer: Writer; size: number };
  constructor(private readonly create: (name: string, mime: string) => Writer) {}

  reset() {
    clearTimeout(this.expiry);
    const old = this.current;
    this.current = undefined;
    old?.writer.remove();
  }

  async put(m: Fragment): Promise<true> {
    const at = m.at ?? 0;
    if (m.then === 'preview' || !m.id || !/^[\w.+-]+\/[\w.+-]+$/.test(m.mime) ||
        !Number.isSafeInteger(at) || at < 0 || (m.at === undefined && (m.more || this.current))) {
      throw new Refused({ say: 'file.other' });
    }
    if (!this.current) {
      if (at) throw new Refused({ say: 'file.changed' });
      this.current = { first: m, writer: this.create(safeName(m.name), m.mime), size: 0 };
    }
    const { first, size, writer } = this.current;
    if (first.id !== m.id) throw new Refused({ say: 'file.other' });
    try {
      if (size !== at || m.name !== first.name || m.mime !== first.mime || m.then !== first.then ||
          m.data.length > Math.ceil(PART / 3) * 4 || m.data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(m.data)) {
        throw new Refused({ say: 'file.changed' });
      }
      const bytes = Uint8Array.from(atob(m.data), (char) => char.charCodeAt(0));
      if (bytes.length > PART || size + bytes.length > MAX_FILE) throw new Refused({ say: 'file.large' });
      if (!bytes.length && m.more) throw new Refused({ say: 'file.changed' });
      writer.append(bytes);
      this.current.size += bytes.length;
      clearTimeout(this.expiry);
      if (m.more) {
        // A cancelled download can stop before asking for the next fragment.
        this.expiry = setTimeout(() => this.reset(), 30_000);
        return true;
      }
    } catch (error) {
      this.reset();
      throw error;
    }
    this.current = undefined;
    try { await writer.show(); }
    catch (error) { writer.remove(); throw error; }
    return true;
  }
}
