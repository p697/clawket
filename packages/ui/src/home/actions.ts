import type { ItemAction } from '@clawket/inbox';
import { isDelivered } from '../store/echoes';
import { type Row, rowOf, twins } from '../store/merge';
import type { State } from '../store/state';

export type Change = 'remove' | 'reset';

export function mayDo({ host, item, me, level }: Row, action: ItemAction): boolean {
  const may = item.may ?? host.agents.find(({ id }) => id === item.agent)?.may;
  return level === 'open' && me?.write === true && may?.includes(action) === true;
}

export function offers(row: Row, action: Change | 'archive'): boolean {
  if (!row.host.can[action] || !mayDo(row, action)) return false;
  if (action === 'archive') return !!row.item.archived || !!row.host.can.list;
  if (row.item.archived || row.item.job || row.item.parent || ['run', 'allow', 'ask'].includes(row.item.state)) return false;
  return action === 'reset' || row.item.removeKind === 'hide' || row.item.removeKind === 'delete';
}

/** Recheck the row, grant and source at the tap. A menu can outlive the row and even the computer. */
export function currentRow(state: State, row: Row, action: Change | 'archive', epoch?: number) {
  const source = state.sources.find((one) => one.source === row.source);
  if (state.access.loading || source?.phase !== 'live' || (epoch !== undefined && source.epoch !== epoch)) return;
  const item = source.items.find((one) => one.key === row.key);
  const now = item && rowOf(source, state.access, item);
  if (!now || now.asOf !== undefined || !offers(now, action) || now.item.archived !== row.item.archived) return;
  if (action === 'remove' && now.item.removeKind !== row.item.removeKind) return;
  return now;
}

function outstanding(state: State, item: Row['item']): boolean {
  const { key } = item;
  const conv = state.convs[key];
  return !!(state.drafts[key] || item.queued || (conv?.live && !conv.ended) || conv?.asks.length || conv?.queued.length || conv?.unsure.length ||
    state.echoes[key]?.some((message) => !isDelivered(message)) ||
    state.echoes.new?.some((message) => message.create?.from === key && !isDelivered(message)));
}

/** An old connection and a paired computer can still point at one history during an upgrade. */
export function hasPending(state: State, { item }: Row): boolean {
  if (outstanding(state, item)) return true;
  return twins(state.sources).some(([old, linked]) =>
    old.key === item.key ? outstanding(state, linked) : linked.key === item.key && outstanding(state, old));
}
