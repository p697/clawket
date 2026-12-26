import { imagePayloadMimeType, mimeOf, type Pic, Refused } from '@clawket/inbox';

export const MOST = 6;
/** The engine accepts at most 100 MiB for a single upload. */
const MAX = 100 * 1024 * 1024;
const local = new WeakMap<Pic, Blob>();
const unfinished = new WeakMap<Pic, number>();
const listeners = new WeakMap<Pic, Set<() => void>>();

export function showProgress(pic: Pic, progress?: number) {
  if (progress !== undefined) unfinished.set(pic, progress);
  else unfinished.delete(pic);
  for (const listen of listeners.get(pic) ?? []) listen();
}

export function observe(pic: Pic, listener: () => void) {
  let all = listeners.get(pic);
  if (!all) listeners.set(pic, (all = new Set()));
  all.add(listener);
  return () => { all.delete(listener); };
}
export const progressOf = (pic: Pic) => unfinished.get(pic);

export async function encoded(blob: Blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

async function thumbnail(file: File) {
  let image: ImageBitmap | undefined;
  try {
    image = await createImageBitmap(file);
    const scale = Math.min(1, 144 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const context = canvas.getContext('2d');
    if (!context) return;
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const thumb = canvas.toDataURL('image/jpeg', .7);
    return { w: image.width, h: image.height, ...(thumb.length < 40 * 1024 && { thumb }) };
  } catch {
    return;
  } finally {
    image?.close();
  }
}

/** A file picked in this tab belongs to this exact draft or outbox entry. Paths and picture IDs cannot grant access. */
export async function keepFile(file: File, id: string): Promise<Pic> {
  if (file.size > MAX) throw new Refused({ say: 'error.tooLarge' });
  if (!file.size) throw new Refused({ say: 'file.failed' });
  const name = file.name.replace(/[\u0000-\u001f\u007f/\\:\u202a-\u202e\u2066-\u2069]/g, '_').trim() || 'attachment';
  const type = imagePayloadMimeType(await encoded(file.slice(0, 12)));
  const mime = type || file.type || mimeOf(name);
  if (mime.startsWith('image/') && !type) throw new Refused({ say: 'file.unreadable' });
  const pic: Pic = { id: `tab/${id}`, name, mime, size: file.size, ...(type && await thumbnail(file)) };
  local.set(pic, file);
  return pic;
}

export async function filePart(pic: Pic, at: number, limit: number) {
  const file = local.get(pic);
  if (!file) throw new Refused({ say: 'file.gone' });
  return { data: await encoded(file.slice(at, at + limit)), more: at + limit < file.size };
}
