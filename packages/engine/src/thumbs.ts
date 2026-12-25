import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { preview, type Preview } from './platform';
import { removeFile, replaceFile } from './store/files';

const MOST = 400;
/** Each starts one or two programs. */
const AT_ONCE = 2;

/** Small versions of pictures and covers of films, kept so that each is made once. */
export class Thumbs {
  private readonly folder: string;
  private readonly making = new Map<string, Promise<Buffer | undefined>>();
  private readonly lanes: Promise<unknown>[] = Array.from({ length: AT_ONCE }, () => Promise.resolve());
  private next = 0;

  constructor(home: string, private readonly make: (path: string, kind: 'image' | 'video') => Promise<Preview | undefined> = preview) {
    this.folder = join(home, 'thumbs');
  }

  /** `id` names this version of the file. Undefined when there is none to be made. */
  async of(id: string, path: string, kind: 'image' | 'video'): Promise<Buffer | undefined> {
    const file = join(this.folder, `${id}.jpg`);
    try {
      return readFileSync(file);
    } catch {
      // Not made yet.
    }
    let making = this.making.get(id);
    if (!making) {
      const lane = this.next++ % AT_ONCE;
      making = this.lanes[lane]!.then(() => this.draw(file, path, kind));
      this.lanes[lane] = making.catch(() => {});
      this.making.set(id, making);
      void making.catch(() => {}).then(() => this.making.delete(id));
    }
    return making;
  }

  private async draw(file: string, path: string, kind: 'image' | 'video'): Promise<Buffer | undefined> {
    const made = await this.make(path, kind);
    if (!made || made === 'itself') return undefined;
    try {
      mkdirSync(this.folder, { recursive: true, mode: 0o700 });
      this.sweep();
      writeFileSync(`${file}.tmp`, made.jpeg, { mode: 0o600 });
      replaceFile(`${file}.tmp`, file);
    } catch {
      // A full disk only means that it is made again.
    }
    return made.jpeg;
  }

  private sweep(): void {
    const all = readdirSync(this.folder).map((name) => join(this.folder, name));
    if (all.length < MOST) return;
    const at = (path: string): number => statSync(path, { throwIfNoEntry: false })?.mtimeMs ?? 0;
    const oldest = all.map((path) => ({ path, at: at(path) })).sort((a, b) => a.at - b.at).slice(0, MOST / 4);
    for (const { path } of oldest) removeFile(path);
  }
}
