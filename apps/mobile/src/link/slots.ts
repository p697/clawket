import { isLinkSlot } from './slot-id';
export { isLinkSlot };
import { innerKey, itemKey, scopedId, splitKey, splitScoped, type Access, type Echo, type Kept } from '@clawket/inbox';
import { useEffect, useSyncExternalStore } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { isClientEnabled } from '../config/public';
import { ManualSessions, type ManualSessionEntry } from '../services/manual-sessions';

type List = Kept['lists'][string];
export type Unit = {
  source: string;
  agent: string;
  /** Last activity, for the initial choice only. */
  at: number;
  /** A coding Agent has no assistants. An empty string means the main one isn't known. */
  person?: string;
  replaces: string[];
};
const KEY = 'clawket.link.units.v1';
const NONE: Unit[] = [];
// A read error is not an authoritative empty list. Continue to serve legacy connections.
const UNAVAILABLE: Unit[] = [];
export const unitsUnavailable = (units?: Unit[]) => units === UNAVAILABLE;
let known: Unit[] | undefined;
let restoring: Promise<void> | undefined;
let writing = Promise.resolve();
const listeners = new Set<() => void>();
const subscribe = (listen: () => void) => { listeners.add(listen); return () => { listeners.delete(listen); }; };
const announce = (next: Unit[]) => { known = next; listeners.forEach(f => f()); };
export const slotId = (unit: Pick<Unit, 'source' | 'agent'>) => 'link:' + scopedId(unit.source, unit.agent);


/** Store only identifiers and activity times. The authoritative choice and its cooldown remain in SecureStore. */
function restore() {
  if (known && known !== UNAVAILABLE) return Promise.resolve();
  return restoring ??= AsyncStorage.getItem(KEY).then(raw => {
    if (known && known !== UNAVAILABLE) return;
    const parsed: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(parsed)) throw new Error('invalid slots');
    announce(parsed.filter(u => u && typeof u.source === 'string' && typeof u.agent === 'string' &&
      u.agent && isLinkSlot(slotId(u)) && Number.isFinite(u.at) && Array.isArray(u.replaces) &&
      u.replaces.every((fp: unknown) => typeof fp === 'string') && (u.person === undefined || typeof u.person === 'string')));
  }).catch(() => { restoring = undefined; if (!known) announce(UNAVAILABLE); });
}
const snapshot = () => isClientEnabled() ? known : NONE;
export function useUnits() {
  const units = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => { if (!units) void restore(); }, [units]);
  return units;
}
function commit(next: Unit[]) {
  if (JSON.stringify(known) === JSON.stringify(next)) return;
  announce(next);
  writing = writing.then(() => next.length ? AsyncStorage.setItem(KEY, JSON.stringify(next)) :
    AsyncStorage.removeItem(KEY)).catch(() => undefined);
}

export async function pruneUnits(ids: string[]) {
  await restore();
  if (known && known !== UNAVAILABLE) commit(known.filter(unit => ids.includes(unit.source)));
  await writing;
  await ManualSessions.removeWhere(id => isLinkSlot(id) && !ids.some(source => id.startsWith('link:' + source + '/')));
}

/** A transient empty list never changes the choice. Reorder only on a fresh list, not on a ping. */
export function unitsOf(source: string, { host, items }: List): Unit[] {
  if (!/^l[a-f0-9]{16}$/.test(source)) return [];
  return host.agents.flatMap(seat => {
    const agent = seat.id;
    if (!agent || !isLinkSlot(slotId({ source, agent }))) return [];
    const active = items.filter(i => i.agent === agent && splitKey(i.key)?.source === source);
    const member = seat.members?.find(m => m.main) ?? (seat.members?.length === 1 ? seat.members[0] : undefined);
    const person = seat.place === 'person' ? member?.id ?? '' : undefined;
    return [{
      source, agent, at: Math.max(0, ...active.map(i => i.at)), person,
      replaces: (host.replaces ?? []).filter(r => r.agent === agent && !!r.fp).map(r => r.fp),
    }];
  }).sort((a, b) => b.at - a.at);
}

export async function recordUnits(source: string, list: List) {
  const units = unitsOf(source, list);
  if (!units.length) return;
  await restore();
  if (known && known !== UNAVAILABLE) commit([...known.filter(unit => unit.source !== source), ...units]);
}

// A page outbox includes both the original request and its confirmed receipt, even after a reconnect.
// Never grant from a title, a list entry, an uncertain send or an ordinary reply.
export function createdSession(echo: Echo, links: readonly { id: string }[], units: readonly Unit[]): ManualSessionEntry | undefined {
  const { create, key, nonce, state, to } = echo;
  if (!create || !nonce || create.nonce !== nonce || state !== 'sent' || !to || to === 'unsure' || !key) return;
  const target = splitKey(key);
  if (!target || !links.some(link => link.id === target.source)) return;
  const { source, agent, session } = target;
  if (create.agent !== scopedId(source, agent)) return;
  const unit = units.find(u => u.source === source && u.agent === agent);
  if (unit?.person === undefined || typeof create.place !== 'string') return;
  const member = splitScoped(create.place);
  if (member?.source !== source) return;
  return { connectionId: slotId(unit), agentId: member.id, key: session };
}

export function withLinks(
  access: Access, chosen: string | null, units: readonly Unit[], fingerprints: ReadonlyMap<string, string>,
  manual: readonly ManualSessionEntry[] = [],
): Access {
  if (access.loading || access.full || !units.length) return access;
  const rules = [...access.rules];
  for (const unit of units) {
    const { source, agent, person } = unit;
    // A new app-created thread belongs to one member of an already accessible Agent.
    const addCreated = (member: string) => {
      const owner = splitScoped(member);
      if (owner?.source !== source) return;
      const keys = manual.filter(m => m.connectionId === slotId(unit) && m.agentId === owner.id)
        .map(m => itemKey(source, innerKey(agent, m.key)));
      if (keys.length) rules.push({ source, agent, person: member, keys, level: 'open' });
    };
    if (slotId(unit) === chosen) {
      if (person === undefined) rules.push({ source, agent, level: 'open' });
      else if (person && splitScoped(person)?.source === source) {
        addCreated(person);
        rules.push({ source, agent, person, main: true, level: 'open' }, { source, agent, person, level: 'preview' });
      }
      continue;
    }
    // Upgrade only the matching computer and product. Never borrow a whole account by display name.
    for (const rule of access.rules) {
      const fp = fingerprints.get(rule.source);
      if (!fp || !unit.replaces.includes(fp) || (rule.agent && rule.agent !== agent)) continue;
      const old = rule.person && splitScoped(rule.person);
      if (rule.person && old?.source !== rule.source) continue;
      if (old && rule.level === 'open' && rule.main && !rule.keys) addCreated(scopedId(source, old.id));
      const keys = rule.keys?.flatMap(key => {
        const inner = splitKey(key);
        return inner && inner.source === rule.source && inner.agent === agent ? [itemKey(source, inner.inner)] : [];
      });
      rules.push({ ...rule, source, agent, person: old ? scopedId(source, old.id) : undefined, keys });
    }
  }
  return { ...access, rules };
}
