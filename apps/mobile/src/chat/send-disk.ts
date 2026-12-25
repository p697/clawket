import { Directory, File, Paths } from 'expo-file-system';
import type { SendDisk } from './send-files';

const root = () => new Directory(Paths.document, 'client', 'sends');
const main = (source: string) => new File(root(), `${source}.json`);
const draft = (source: string) => new File(root(), `${source}.tmp`);
const folder = (source: string) => new Directory(root(), source);

function remove(target: File | Directory): void {
  try {
    if (target.exists) target.delete();
  } catch { /* The next start tries again. */ }
}

/** `Documents/client/sends`: small synchronous files, because a message must be on disk before it leaves. */
export const sendDisk: SendDisk = {
  read(source) {
    // Replacing a file removes the old one first, so the new one may have been left under its draft name.
    const file = main(source);
    if (!file.exists && draft(source).exists) draft(source).moveSync(file);
    return file.exists ? file.textSync() : null;
  },
  write(source, text) {
    root().create({ intermediates: true, idempotent: true });
    const file = draft(source);
    file.write(text);
    file.moveSync(main(source), { overwrite: true });
  },
  remove(source) {
    for (const target of [draft(source), main(source), folder(source)]) remove(target);
  },
  async keep(source, name, image) {
    const part = new File(folder(source), `${name}.part`);
    folder(source).create({ intermediates: true, idempotent: true });
    try {
      await new File(image.uri).copy(part, { overwrite: true });
    } catch {
      if (!image.base64) throw new Error('The attachment is gone');
      part.write(image.base64, { encoding: 'base64' });
    }
    part.moveSync(new File(folder(source), name), { overwrite: true });
  },
  drop(source, name) {
    remove(new File(folder(source), name));
  },
  names(source) {
    try {
      return folder(source).exists ? folder(source).list().map(entry => entry.name) : [];
    } catch {
      return [];
    }
  },
  uriOf(source, name) {
    return new File(folder(source), name).uri;
  },
};
