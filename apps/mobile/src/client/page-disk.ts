import { Directory, File, Paths } from 'expo-file-system';
import { digest } from '@clawket/link/fingerprint';
import { keepPictures, resetPictures } from './media';
import { PageStore, type PageDisk } from './kept';

const directory = () => new Directory(Paths.document, 'client', 'page');
const file = (name: string) => new File(directory(), name);
const files = (key: string) => {
  // Neither a conversation key nor a session title can become part of a file path.
  const id = Array.from(digest(key), (b) => b.toString(16).padStart(2, '0')).join('');
  return { next: file(id + '.tmp'), current: file(id + '.json') };
};

const disk: PageDisk = {
  read(name) {
    const { next, current } = files(name);
    if (!current.exists && next.exists) next.moveSync(current);
    return current.exists ? current.textSync() : null;
  },
  write(name, value) {
    const { next, current } = files(name);
    if (value === null) {
      if (next.exists) next.delete();
      if (current.exists) current.delete();
      return;
    }
    directory().create({ intermediates: true, idempotent: true });
    next.write(value);
    next.moveSync(current, { overwrite: true });
  },
};

let store: PageStore | undefined;
export function pageStore() {
  return store ??= new PageStore(disk, keepPictures);
}

export function resetPage() {
  store = undefined;
  resetPictures();
  if (directory().exists) directory().delete();
}
