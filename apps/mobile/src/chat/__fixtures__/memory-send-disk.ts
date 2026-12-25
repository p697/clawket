import type { PendingImage } from '../../types/chat';
import { resetMessageQueueStore } from '../messageQueue';
import { resetSendFiles, type SendDisk } from '../send-files';

/** A disk that outlives the "process": `restart` is what the next one finds. */
export class MemorySendDisk implements SendDisk {
  readonly texts = new Map<string, string>();
  readonly copies = new Map<string, Map<string, string>>();
  full = false;
  unreadable = false;
  writes = 0;

  read(source: string): string | null {
    if (this.unreadable) throw new Error('unreadable');
    return this.texts.get(source) ?? null;
  }

  write(source: string, text: string): void {
    if (this.full) throw new Error('No space left on device');
    this.writes += 1;
    this.texts.set(source, text);
  }

  remove(source: string): void {
    this.texts.delete(source);
    this.copies.delete(source);
  }

  async keep(source: string, name: string, image: PendingImage): Promise<void> {
    await Promise.resolve();
    if (!image.base64) throw new Error('The attachment is gone');
    if (!this.copies.has(source)) this.copies.set(source, new Map());
    this.copies.get(source)!.set(name, image.base64);
  }

  drop(source: string, name: string): void {
    this.copies.get(source)?.delete(name);
  }

  names(source: string): string[] {
    return [...this.copies.get(source)?.keys() ?? []];
  }

  uriOf(source: string, name: string): string {
    return `file:///kept/${source}/${name}`;
  }

  /** What is on the disk at this very moment, as if the process were killed now. */
  snapshot(): MemorySendDisk {
    const taken = new MemorySendDisk();
    for (const [source, text] of this.texts) taken.texts.set(source, text);
    for (const [source, copies] of this.copies) taken.copies.set(source, new Map(copies));
    return taken;
  }
}

/** Starts a new process on this disk. */
export function startOn(disk: SendDisk | null): void {
  resetMessageQueueStore();
  resetSendFiles(disk);
}
