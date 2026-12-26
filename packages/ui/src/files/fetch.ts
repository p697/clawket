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

interface Copy {
  users: number;
  stop(): void;
  loaded: Promise<Loaded>;
}

/** One read while the file is visible or being saved. Closing the last viewer also stops long downloads. */
export class Copies {
  private entries = new Map<string, Copy>();
  constructor(readonly source: Source, readonly far: boolean) {}

  use(file: Img, small: boolean, progress: Progress = () => {}) {
    const id = scopedId(this.source.id, JSON.stringify([file.ref, small, file.size]));
    let entry = this.entries.get(id);
    if (!entry) {
      let gone = false;
      const left = () => gone;
      const loaded = read(this.source, file, small, this.far, progress, left).then((blob) => {
        if (left()) throw failed();
        return { url: URL.createObjectURL(blob), blob };
      });
      entry = { users: 0, loaded, stop: () => { gone = true; } };
      this.entries.set(id, entry);
      void loaded.catch(() => {
        if (entry === this.entries.get(id)) this.entries.delete(id);
      });
    }
    entry.users++;
    let done = false;
    return {
      loaded: entry.loaded,
      release: () => {
        if (done) return;
        done = true;
        if (--entry.users === 0 && this.entries.get(id) === entry) this.drop(id, entry);
      },
    };
  }

  private drop(id: string, entry: Copy) {
    this.entries.delete(id);
    entry.stop();
    void entry.loaded.then(({ url }) => URL.revokeObjectURL(url), () => {});
  }

  clear() {
    for (const [id, entry] of this.entries) this.drop(id, entry);
  }
}
