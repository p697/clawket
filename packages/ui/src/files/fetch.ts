import { type Bytes, type Img, mimeOf, Refused, scopedId, type Source } from '@clawket/inbox';

/** Full size limit over a relayed connection, and maximum for a document shown as plain text. */
export const FAR = 80_000_000;
export const PEEK = 1_000_000;
const PART = 400_000;
type Progress = (percent: number) => void;
const changed = () => new Refused({ say: 'file.changed' });
const failed = () => new Refused({ say: 'file.failed' });
const blobOf = ({ data, mime }: Bytes, name = '') => new Blob([data as Uint8Array<ArrayBuffer>], { type: mime ?? mimeOf(name) });

/** Fail closed if a range changes underneath us, arrives short or the page leaves. */
export async function read(source: Source, file: Img, small: boolean, far: boolean, progress: Progress, left: () => boolean) {
  if (file.gone) throw new Refused({ say: `file.${file.gone}` });
  const { ref, size, name } = file;
  if (!ref) throw failed();
  if (small) return blobOf(await source.bytes(ref, 'small'), name);
  if (far && size && size > FAR) throw new Refused({ say: 'file.large' });
  const chunk = source.kind === 'connection' ? 256 * 1024 : PART;
  if (!size || size <= chunk) {
    const bytes = await source.bytes(ref);
    if (size != null && size !== bytes.data.length) throw changed();
    if (far && bytes.data.length > FAR) throw new Refused({ say: 'file.large' });
    return blobOf(bytes, name);
  }
  const parts: Blob[] = [];
  const count = Math.ceil(size / chunk);
  let next = 0;
  let done = 0;
  let stopped = false;
  let all: Blob | undefined;
  const take = async () => {
    while (!stopped && next < count) {
      if (left()) throw failed();
      const i = next++;
      const at = chunk * i;
      const n = Math.min(chunk, size - at);
      const part = await source.bytes(ref, { at, n });
      if (stopped) return;
      if (part.size !== undefined && part.size !== size) throw changed();
      // A source which does not understand ranges returns the complete file.
      if (part.data.length === size) {
        all = blobOf(part, name);
        stopped = true;
        return;
      }
      if (part.data.length !== n) throw failed();
      parts[i] = blobOf(part, name);
      if (!left()) progress(Math.round(++done * 100 / count));
    }
  };
  try {
    await Promise.all([take(), take(), take()]);
    if (left()) throw failed();
    return all ?? new Blob(parts, { type: parts[0].type });
  } finally {
    stopped = true;
  }
}

export interface Loaded { url: string; blob: Blob }

/** Each conversation owns its URLs. Release even a late arrival after a change of device or access. */
export class Copies {
  private entries = new Map<string, Promise<Loaded>>();
  private epoch = 0;
  constructor(readonly source: Source, readonly far: boolean) {}

  get(file: Img, small: boolean, progress: Progress = () => {}) {
    const id = scopedId(this.source.id, JSON.stringify([file.ref, small, file.size]));
    let promise = this.entries.get(id);
    if (!promise) {
      const epoch = this.epoch;
      const left = () => this.epoch !== epoch;
      promise = read(this.source, file, small, this.far, progress, left).then((blob) => {
        if (left()) throw failed();
        return { url: URL.createObjectURL(blob), blob };
      });
      this.entries.set(id, promise);
      void promise.catch(() => {
        if (promise === this.entries.get(id)) this.entries.delete(id);
      });
    }
    return promise;
  }

  clear() {
    this.epoch++;
    for (const entry of this.entries.values()) void entry.then(({ url }) => URL.revokeObjectURL(url), () => {});
    this.entries.clear();
  }
}
