import { join } from './bytes';
import { LinkError, codeOf } from './errors';

/** A small packed part can unpack to a thousand times its size, all of it before anybody can look. */
const SLICE = 4096;

interface Unpacker {
  readable: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } };
  writable: { getWriter(): { write(part: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> } };
}
/** Typed here because the hosts' own libraries describe it in ways that do not fit together. */
const hosts = globalThis as unknown as { DecompressionStream: new (format: 'gzip') => Unpacker };

/** Unpacks gzip and stops as soon as more than `limit` bytes have come out. */
export async function gunzip(packed: Uint8Array, limit: number): Promise<Uint8Array> {
  const { readable, writable } = new hosts.DecompressionStream('gzip');
  const reader = readable.getReader();
  const writer = writable.getWriter();
  const feed = async () => {
    for (let at = 0; at < packed.length; at += SLICE) await writer.write(packed.subarray(at, at + SLICE));
    await writer.close();
  };
  const fed = feed();
  // A damaged pack fails here and in the reader. The reader reports it.
  fed.catch(() => undefined);
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done || !value) break;
      size += value.length;
      if (size > limit) throw new LinkError('too_large');
      parts.push(value);
    }
    await fed;
  } catch (error) {
    reader.cancel().catch(() => undefined);
    writer.abort().catch(() => undefined);
    throw new LinkError(codeOf(error, 'bad_message'));
  }
  return join(parts);
}
