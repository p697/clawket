import type { Host, SourceEvent } from '@clawket/inbox';
import type { Backend } from './backend';
import type { Client } from './clients';
import type { Changes, List } from './list';
import type { State } from './store/state';

/** What the hub adds to a `Host` itself. */
type Known = 'agents' | 'counts' | 'onboarded' | 'ready' | 'since';

export interface AudienceParts {
  list: List;
  state: State;
  backends: readonly Backend[];
  clients: ReadonlySet<Client>;
  /** The computer. `can` names what the hub does not do itself. */
  host(): Omit<Host, Known>;
  tick(): number;
}

const HOST_SOON = 50;
/** More changes than this go out as one list. */
const MANY = 50;

/**
 * Tells every client the same: the computer, its Agents and the rows of the list. The `Gate` in front of each one
 * takes out what it may not have. Only the window differs, so that a device with one project gets the newest of it.
 */
export class Audience {
  /** The first full read is done. */
  isReady = false;
  private timer?: NodeJS.Timeout;
  /** The last `Host` that went out by itself. */
  private said = '';

  constructor(private readonly parts: AudienceParts) {}

  /** Everything from the beginning. */
  hello({ send, viewer }: Client): void {
    const { id, owner, write } = viewer;
    send({ t: 'hello', host: this.host(), me: { id, owner, write }, ...this.parts.list.window(viewer), asOf: this.parts.tick() });
  }

  host(): Host {
    const { host, list, state } = this.parts;
    const { onboarded, quota, since } = state.now;
    const agents = this.shown().map(({ seat }) => {
      const now = quota[seat.id]?.now.filter(({ resets }) => resets === undefined || resets > Date.now());
      return { ...seat, ...(now?.length ? { quota: now } : {}) };
    });
    const given = host();
    return { ...given, can: { ...this.can(), ...given.can }, since, onboarded, ready: this.isReady, agents, counts: list.counts() };
  }

  private can(): Host['can'] {
    const some = (has: (backend: Backend) => unknown) => this.parts.backends.some(has);
    return {
      conv: true, list: true, create: true, files: true, upload: true, find: true, archive: true, remove: true,
      ...(some(({ seat, reset }) => reset && seat.may.includes('reset')) ? { reset: true as const } : {}),
      ...(some(({ models }) => models) ? { models: true as const } : {}),
      ...(some(({ skills }) => skills) ? { skills: true as const } : {}),
      ...(some(({ check }) => check) ? { check: true as const } : {}),
      ...(some(({ quota }) => quota) ? { quota: true as const } : {}),
      ...(some(({ seat, permissions }) => permissions && seat.modes) ? { permissions: true as const } : {}),
      ...(some(({ official }) => official) ? { official: true as const } : {}),
    };
  }

  /** Those the user has not hidden. */
  shown(): Backend[] {
    const { hidden } = this.parts.state.now;
    return this.parts.backends.filter(({ agent }) => !hidden.includes(agent));
  }

  /** Gathered for a moment, and only when something in it is another. Also for what `options.host` tells. */
  hostChanged(): void {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      const host = this.host();
      const now = JSON.stringify(host);
      if (this.said === now) return;
      this.said = now;
      this.toAll({ t: 'host', host });
    }, HOST_SOON);
  }

  private toAll(event: SourceEvent): void {
    for (const client of this.parts.clients) client.send(event);
  }

  /** About one conversation. Nobody hears of one that the list does not have. */
  tell(key: string, event: SourceEvent): void {
    if (this.parts.list.find(key)) this.toAll(event);
  }

  rows(changes: Changes): void {
    const items = [...changes.values()].filter((item) => item !== undefined);
    const isMany = changes.size > MANY && items.length > 0;
    if (isMany) for (const { send, viewer } of this.parts.clients) send({ t: 'items', ...this.parts.list.window(viewer), asOf: this.parts.tick() });
    else for (const item of items) this.toAll({ t: 'item', item });
    for (const [key, item] of changes) if (!item) this.toAll({ t: 'gone', key, why: 'removed' });
  }

  stop(): void {
    clearTimeout(this.timer);
  }
}
