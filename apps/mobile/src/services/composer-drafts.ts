import AsyncStorage from '@react-native-async-storage/async-storage';
import { useMemo, useSyncExternalStore } from 'react';

// Reads, writes and conditional legacy consumption share one ordering boundary.
// A slow pre-send write must never resurrect a submitted or removed draft.
let composerDraftQueue: Promise<unknown> = Promise.resolve();
function withComposerDraftStorage<T>(operation: () => Promise<T>): Promise<T> {
  const result = composerDraftQueue.then(operation, operation);
  composerDraftQueue = result.then(() => undefined, () => undefined);
  return result;
}

const prefix = 'clawket.draft.v2.';
const connectionPrefix = (id: string) => prefix + encodeURIComponent(id).replace(/\./g, '%2E') + '.';

function scopedKey(connectionId: string, agentId: string, sessionKey: string): string {
  return connectionPrefix(connectionId) + JSON.stringify([agentId, sessionKey]);
}

// One memory-only snapshot for mounted lists. Never fetch values for a list,
// scan again on a keystroke, or keep a second persistent index to reconcile.
const empty: ReadonlySet<string> = new Set();
let keys = empty;
let generation = 0;
const listeners = new Set<() => void>();
function publish(next: ReadonlySet<string>) {
  keys = next.size ? next : empty;
  listeners.forEach(notify => notify());
}
function mark(key: string, present: boolean) {
  if (!listeners.size || keys.has(key) === present) return;
  const next = new Set(keys);
  if (present) next.add(key);
  else next.delete(key);
  publish(next);
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  if (listeners.size === 1) {
    const current = ++generation;
    void withComposerDraftStorage(async () => {
      if (current !== generation) return;
      const saved = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(prefix));
      if (current === generation && saved.length) publish(new Set(saved));
    }).catch(() => { /* A failed lookup never prevents opening or editing a conversation. */ });
  }
  return () => {
    listeners.delete(notify);
    if (listeners.size === 0) {
      generation++;
      keys = empty;
    }
  };
}

const snapshot = () => keys;
const unavailable = () => empty;
const ignore = () => () => {};
type Destination = { connectionId: string; agentId: string; sessionKey: string; canCompose?: boolean };

/** The UI learns only whether a currently editable destination has a saved draft. */
export function useComposerDraftPresence(enabled: boolean) {
  const saved = useSyncExternalStore(enabled ? subscribe : ignore, enabled ? snapshot : unavailable, unavailable);
  return useMemo(() => saved.size ? (row: Destination) => row.canCompose === true
    && saved.has(scopedKey(row.connectionId, row.agentId, row.sessionKey)) : null, [saved]);
}

export const composerDraftStorage = {
  _draftKey(agentId: string, sessionKey: string, connectionId?: string): string {
    if (connectionId) return scopedKey(connectionId, agentId, sessionKey);
    return `clawket.draft.${agentId}-${sessionKey}`;
  },

  async setComposerDraft(agentId: string, sessionKey: string, text: string, connectionId?: string): Promise<void> {
    const key = this._draftKey(agentId, sessionKey, connectionId);
    await withComposerDraftStorage(async () => {
      if (text) await AsyncStorage.setItem(key, text);
      else await AsyncStorage.removeItem(key);
      if (connectionId) mark(key, Boolean(text));
    });
  },

  async getComposerDraft(agentId: string, sessionKey: string, connectionId?: string): Promise<string | null> {
    const key = this._draftKey(agentId, sessionKey, connectionId);
    return withComposerDraftStorage(() => AsyncStorage.getItem(key));
  },

  async clearComposerDraftIfMatches(agentId: string, sessionKey: string, expected: string, connectionId?: string): Promise<boolean> {
    const key = this._draftKey(agentId, sessionKey, connectionId);
    return withComposerDraftStorage(async () => {
      if (await AsyncStorage.getItem(key) !== expected) return false;
      await AsyncStorage.removeItem(key);
      if (connectionId) mark(key, false);
      return true;
    });
  },

  /** Called when returning to the page. Never adopt an unscoped or another connection's draft. */
  async readScopedDrafts(targets: Destination[]): Promise<Array<Destination & { text: string }>> {
    return withComposerDraftStorage(async () => {
      const byKey = new Map(targets.map(row => [scopedKey(row.connectionId, row.agentId, row.sessionKey), row]));
      const names = (await AsyncStorage.getAllKeys()).filter(key => byKey.has(key));
      if (!names.length) return [];
      const drafts = await AsyncStorage.multiGet(names);
      return drafts.flatMap(([key, text]) => {
        const destination = byKey.get(key);
        return destination && text ? [{ ...destination, text }] : [];
      });
    });
  },

  async clearConnectionComposerDrafts(connectionId: string): Promise<void> {
    const owned = connectionPrefix(connectionId);
    await withComposerDraftStorage(async () => {
      const stored = (await AsyncStorage.getAllKeys()).filter(key => key.startsWith(owned));
      if (stored.length) await AsyncStorage.multiRemove(stored);
      if (keys.size) {
        const next = new Set([...keys].filter(key => !key.startsWith(owned)));
        if (next.size !== keys.size) publish(next);
      }
    });
  },
};
