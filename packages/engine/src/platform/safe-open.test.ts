import { closeSync, constants, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../../test/home';
import { openSafely } from './safe-open';

function folders() {
  const home = realpathSync.native(temporaryHome());
  for (const name of ['project', 'secret']) mkdirSync(join(home, name));
  writeFileSync(join(home, 'project', 'file'), 'shown');
  writeFileSync(join(home, 'secret', 'file'), 'secret');
  return { home, path: join(home, 'project', 'file'), secret: join(home, 'secret', 'file') };
}
const read = (opened: { fd: number } | undefined) => {
  if (!opened) return undefined;
  const text = readFileSync(opened.fd, 'utf8');
  closeSync(opened.fd);
  return text;
};
/** Windows has no flag against links and may not make links without a permission; this computer stands in for it. */
const systems = {
  'this system': (path: string, flags: number) => openSync(path, flags),
  Windows: (path: string, flags: number) => openSync(path, flags & ~(constants.O_NOFOLLOW ?? 0) & ~(constants.O_NONBLOCK ?? 0)),
};
const links = (() => {
  try {
    symlinkSync('nowhere', join(temporaryHome(), 'link'));
    return true;
  } catch {
    return false;
  }
})();

describe.each(Object.entries(systems))('opening a checked file on %s', (_, open) => {
  it('gives the file and its size', () => {
    const { path } = folders();
    const opened = openSafely(path, open);
    expect([opened?.size, read(opened)]).toEqual([5, 'shown']);
  });

  it('refuses what is no file or not there', () => {
    const { home, path } = folders();
    expect([openSafely(join(home, 'project'), open), openSafely(`${path}-gone`, open)]).toEqual([undefined, undefined]);
  });

  it.runIf(links)('refuses a link, and a path that leads through one', () => {
    const { home, secret } = folders();
    symlinkSync(secret, join(home, 'project', 'link'));
    symlinkSync(join(home, 'secret'), join(home, 'folder'));
    expect([openSafely(join(home, 'project', 'link'), open), openSafely(join(home, 'folder', 'file'), open)]).toEqual([undefined, undefined]);
  });

  const swaps: Record<string, (at: ReturnType<typeof folders>) => () => void> = {
    'the file by a link': ({ path, secret }) => {
      rmSync(path);
      symlinkSync(secret, path);
      return () => {};
    },
    'its folder by a link': ({ home }) => {
      renameSync(join(home, 'project'), join(home, 'was'));
      symlinkSync(join(home, 'secret'), join(home, 'project'));
      return () => {};
    },
    'its folder by a link, and back once it is open': ({ home }) => {
      renameSync(join(home, 'project'), join(home, 'was'));
      symlinkSync(join(home, 'secret'), join(home, 'project'));
      return () => {
        rmSync(join(home, 'project'));
        renameSync(join(home, 'was'), join(home, 'project'));
      };
    },
    'the file by another file': ({ path, secret }) => {
      rmSync(path);
      linkSync(secret, path);
      return () => {};
    },
  };
  it.runIf(links).each(Object.entries(swaps))('refuses when somebody replaces %s between the check and the opening', (name, swap) => {
    const at = folders();
    let swapped = false;
    const opened = openSafely(at.path, (path, flags) => {
      const back = swap(at);
      swapped = true;
      try {
        return open(path, flags);
      } finally {
        back();
      }
    });
    expect([swapped, read(opened)], name).toEqual([true, undefined]);
  });
});
