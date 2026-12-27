import { statSync } from 'node:fs';
import { join } from 'node:path';
import type { Item } from '@clawket/inbox';

/** An approval replaces a running row until it has an answer. Old questions have no live request id. */
export function interruptionRisk(item: Pick<Item, 'state' | 'ask'>): boolean {
  return item.state === 'run' || item.ask !== undefined;
}

// Squirrel stages a replacement in the user's caches. A cross-volume move can leave the old app partly removed.
export function sameUpdateVolume(exe: string, home: string, device = (file: string) => statSync(file).dev): boolean {
  try {
    return device(exe) === device(join(home, 'Library', 'Caches'));
  } catch {
    return false;
  }
}

/** One native updater, owned by the main process. No feed or command comes from the renderer. */
export type UpdateStatus = 'idle' | 'checking' | 'downloading' | 'ready' | 'installing';

export function updateFeed(packaged: boolean, official: boolean, platform: string, arch: string) {
  if (!packaged || !official || platform !== 'darwin' || !['arm64', 'x64'].includes(arch)) return;
  return 'https://github.com/p697/clawket/releases/latest/download/clawket-mac-' + arch + '.json';
}

export function updates(actions: {
  check(): void;
  changed(status: UpdateStatus): void;
  report(result: 'current' | 'failed'): void;
  confirm(): boolean;
  install(): boolean;
  undo?(): void;
  visible(): boolean;
}) {
  let state: UpdateStatus = 'idle';
  let manual = false;
  function set(next: UpdateStatus) {
    state = next;
    actions.changed(next);
  }
  function fail() {
    const report = manual || state === 'installing';
    if (state === 'installing') actions.undo?.();
    manual = false;
    set('idle');
    if (report) actions.report('failed');
  }
  function offer() {
    if (state !== 'ready' || !actions.confirm()) return;
    set('installing');
    try {
      if (!actions.install()) set('ready');
    } catch { fail(); }
  }
  return {
    check(requested = false) {
      if (state === 'ready') {
        if (requested) offer();
        return;
      }
      if (state !== 'idle') return;
      manual = requested;
      set('checking');
      try { actions.check(); } catch { fail(); }
    },
    found() { if (state === 'checking') set('downloading'); },
    downloaded() {
      if (state !== 'checking' && state !== 'downloading') return;
      const show = manual || actions.visible();
      manual = false;
      set('ready');
      if (show) offer();
    },
    current() {
      if (state !== 'checking') return;
      const report = manual;
      manual = false;
      set('idle');
      if (report) actions.report('current');
    },
    fail,
  };
}
