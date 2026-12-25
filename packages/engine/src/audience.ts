import type { Host, Item, SourceEvent } from '@clawket/inbox';
import type { Backend } from './backend';
import { itemFor, type Client } from './clients';
import type { Change, List } from './list';
import { sees, seesAgent, type Viewer } from './scope';
import type { State } from './store/state';

/** What the hub adds to a `Host` itself. */
type Known = 'agents' | 'counts' | 'onboarded' | 'ready' | 'since';

export interface AudienceParts {
  list: List;
  state: State;
  backends: readonly Backend[];
  clients: ReadonlySet<Client>;
  /** The computer, as this receiver may see it. `can` names what the hub does not do itself. */
  host(viewer: Viewer): Omit<Host, Known>;
  tick(): number;
}

const HOST_SOON = 50;
/** More changes than this go out as one list. */
const MANY = 50;

/** Tells each client what it may know: the computer, its Agents and the rows of the list. */
export class Audience {
  /** The first full read is done. */
  isReady = false;
  private timer?: NodeJS.Timeout;

  constructor(private readonly parts: AudienceParts) {}

  /** Everything from the beginning. */
  hello(client: Client): void {
    const { viewer } = client;
    const { id, owner, scope, write } = viewer;
    const host = this.hostFor(viewer);
    const { items, more } = this.windowFor(viewer);
    client.host = JSON.stringify(host);
    client.send({
      t: 'hello', host, items, asOf: this.parts.tick(), ...(more ? { more } : {}),
      me: { id, owner, write, ...(!owner && (scope !== 'all' || !write) ? { limited: true as const } : {}) },
    });
  }

  private windowFor(viewer: Viewer): { items: Item[]; more?: true } {
    const { items, more } = this.parts.list.window(viewer);
    return { items: items.map((item) => itemFor(viewer, item)), ...(more ? { more } : {}) };
  }

  hostFor(viewer: Viewer): Host {
    const { host, state } = this.parts;
    const { onboarded, quota, since } = state.now;
    const isOnlyLooking = !viewer.owner && !viewer.write;
    const agents = this.backendsOf(viewer).map(({ seat }) => {
      const now = quota[seat.id]?.now.filter(({ resets }) => resets === undefined || resets > Date.now());
      return { ...seat, ...(now?.length ? { quota: now } : {}), ...(isOnlyLooking ? { may: [] } : {}) };
    });
    const given = host(viewer);
    return {
      ...given,
      can: { ...this.can(), ...given.can },
      since,
      onboarded,
      ready: this.isReady,
      agents,
      ...(viewer.owner ? { counts: this.parts.list.counts() } : {}),
    };
  }

  private can(): Host['can'] {
    const some = (has: (backend: Backend) => unknown) => this.parts.backends.some(has);
    return {
      conv: true, list: true, create: true,
      ...(some(({ models }) => models) ? { models: true as const } : {}),
      ...(some(({ skills }) => skills) ? { skills: true as const } : {}),
      ...(some(({ check }) => check) ? { check: true as const } : {}),
      ...(some(({ quota }) => quota) ? { quota: true as const } : {}),
      ...(some(({ permissions }) => permissions) ? { permissions: true as const } : {}),
      ...(some(({ official }) => official) ? { official: true as const } : {}),
    };
  }

  /** Those a receiver may know of. */
  backendsOf(viewer: Viewer): Backend[] {
    return this.shown().filter(({ agent }) => seesAgent(viewer, agent));
  }

  /** Those the user has not hidden. */
  shown(): Backend[] {
    const { hidden } = this.parts.state.now;
    return this.parts.backends.filter(({ agent }) => !hidden.includes(agent));
  }

  /** Gathered for a moment. Whoever would get what it has already gets nothing. Also for what `options.host` tells. */
  hostChanged(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      for (const client of this.parts.clients) {
        const host = this.hostFor(client.viewer);
        const now = JSON.stringify(host);
        if (client.host === now) continue;
        client.host = now;
        client.send({ t: 'host', host });
      }
    }, HOST_SOON);
  }

  /** To everybody who may know of this conversation. */
  tell(key: string, event: SourceEvent): void {
    for (const client of this.parts.clients) if (this.parts.list.sees(client.viewer, key)) client.send(event);
  }

  rows(changes: ReadonlyMap<string, Change>): void {
    const isMany = changes.size > MANY;
    for (const client of this.parts.clients) {
      const { viewer } = client;
      const mine = [...changes].map(([key, { item, now, was }]) => ({
        key, item: item && now && sees(viewer, now) ? item : undefined, had: was !== undefined && sees(viewer, was), exists: item !== undefined,
      })).filter(({ had, item }) => had || item);
      const items = mine.flatMap(({ item }) => item ?? []);
      if (isMany && items.length > 0) client.send({ t: 'items', ...this.windowFor(viewer), asOf: this.parts.tick() });
      for (const { exists, item, key } of mine) {
        if (!item) client.send({ t: 'gone', key, why: exists ? 'scope' : 'removed' });
        else if (!isMany) client.send({ t: 'item', item: itemFor(viewer, item) });
      }
    }
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}
