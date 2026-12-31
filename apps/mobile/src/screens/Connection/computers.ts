import type { ConnectionDescriptor } from '@clawket/agent-protocol';
import type { ConnectionOutage } from '../../connection/reachability';
import { connectionAgentDefaultName } from '../../connection/registry/connection-name';

/** One connection as the page reads it. `outage` is why it is not live; `undefined` means the phone is not holding it open. */
export type AssistantLink = Readonly<{
  connection: ConnectionDescriptor;
  paused: boolean;
  outage: ConnectionOutage | null | undefined;
}>;

export type ComputerState =
  | Readonly<{ kind: 'online' }>
  | Readonly<{ kind: 'paused' }>
  | Readonly<{ kind: 'idle' }>
  | ConnectionOutage;

export type ComputerGroup = Readonly<{
  /** Null for the connections that do not say which computer they are on. */
  name: string | null;
  links: ReadonlyArray<AssistantLink>;
  state: ComputerState | null;
}>;

/** Pairing names a coding Agent's connection `Codex · Studio`; the second half is the computer. */
export function computerName({ backendKind, label }: Pick<ConnectionDescriptor, 'backendKind' | 'label'>): string | null {
  const product = connectionAgentDefaultName(backendKind);
  const prefix = `${product} · `;
  return product && label.startsWith(prefix) ? label.slice(prefix.length).trim() || null : null;
}

/** What the connections together prove about their computer: one that answers settles it. */
export function computerState(links: ReadonlyArray<AssistantLink>): ComputerState {
  const live = links.filter(link => !link.paused);
  if (live.length === 0) return { kind: 'paused' };
  if (live.some(({ outage }) => outage === null || outage?.kind === 'agent-stopped')) return { kind: 'online' };
  const outages = live.flatMap(({ outage }) => outage ?? []);
  const seen = outages.flatMap(outage => outage.kind === 'computer-offline' && outage.lastSeenAt !== null ? outage.lastSeenAt : []);
  return outages.find(outage => outage.kind === 'no-network')
    ?? (outages.some(outage => outage.kind === 'computer-offline')
      ? { kind: 'computer-offline', lastSeenAt: seen.length > 0 ? Math.max(...seen) : null }
      : outages.find(outage => outage.kind === 'connecting') ?? outages[0] ?? { kind: 'idle' });
}

/** Computers in the order they were added, then everything whose computer is not known. */
export function groupByComputer(links: ReadonlyArray<AssistantLink>): ReadonlyArray<ComputerGroup> {
  const named = new Map<string, AssistantLink[]>();
  const rest: AssistantLink[] = [];
  for (const link of links) {
    const name = computerName(link.connection);
    if (name) named.set(name, [...named.get(name) ?? [], link]);
    else rest.push(link);
  }
  return [
    ...[...named].map(([name, items]) => ({ name, links: items, state: computerState(items) })),
    ...(rest.length > 0 ? [{ name: null, links: rest, state: null }] : []),
  ];
}
