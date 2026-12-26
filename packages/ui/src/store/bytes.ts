import { filePart, showProgress } from './attachments';
import type { Outgoing, Params, Pic, Result, Source, UiHost } from '@clawket/inbox';

const pictures = new WeakMap<Source, Map<string, Promise<string>>>();

/** One address per picture for as long as its source is there. Icons are few and small. */
export function pictureOf(source: Source, ref: string): Promise<string> {
  let known = pictures.get(source);
  if (!known) pictures.set(source, (known = new Map()));
  let address = known.get(ref);
  if (!address) {
    address = source.bytes(ref, 'small').then(({ data, mime }) =>
      URL.createObjectURL(new Blob([data as Uint8Array<ArrayBuffer>], { type: mime ?? '' })));
    address.catch(() => known.delete(ref));
    known.set(ref, address);
  }
  return address;
}

export function releasePictures(source: Source): void {
  for (const address of pictures.get(source)?.values() ?? []) void address.then((url) => URL.revokeObjectURL(url), () => undefined);
  pictures.delete(source);
}

/** Divisible by three, so that the parts in base64 can stand one after the other. */
const PART = 255 * 1024;
/** Files up to this size, all together, travel inside the message. */
const INLINE = 1024 * 1024;

/**
 * The files of a message as its source takes them. A 3.x source is in the shell, which holds the files itself.
 * To a computer they go in parts, before the message.
 */
export async function pack(
  host: UiHost, source: Source, pics: readonly Pic[], upload: (params: Params<'upload'>) => Promise<Result<'upload'>>,
): Promise<Outgoing[]> {
  if (source.kind === 'connection') return pics.map(({ id, mime, name }) => ({ name, mime, pic: id }));
  const isSmall = pics.reduce((sum, { size }) => sum + size, 0) <= INLINE;
  const files: Outgoing[] = [];
  for (const attachment of pics) {
    const { id: pic, mime, name, size } = attachment;
    const id = newNonce();
    let data = '';
    try {
      for (let at = 0, more = true; more; at += PART) {
        const part = pic.startsWith('tab/') ? await filePart(attachment, at, PART) : await host.ask({ t: 'pic', id: pic, at, n: PART });
        more = part.more;
        if (isSmall) data += part.data;
        else {
          const { have } = await upload({ id, name, mime, size, at, data: part.data });
          showProgress(attachment, Math.round(100 * have / size));
        }
      }
    } finally {
      showProgress(attachment);
    }
    files.push(isSmall ? { name, mime, data } : { name, mime, upload: id });
  }
  return files;
}

/** 128 random bits. */
export const newNonce = (): string =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');
