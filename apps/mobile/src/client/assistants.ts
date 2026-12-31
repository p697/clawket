import type { Source, SourceEvent } from '@clawket/inbox';

import type { AssistantFacts } from '../screens/Roster/home-model';

const NOTHING: AssistantFacts = { items: [], down: 'starting' };

function next(facts: AssistantFacts, event: SourceEvent): AssistantFacts {
  switch (event.t) {
    case 'up': return { items: facts.items };
    case 'down': return { ...facts, down: event.why };
    case 'hello': case 'items': return { ...facts, items: event.items };
    case 'item': {
      const { item } = event;
      const isKnown = facts.items.some(({ key }) => key === item.key);
      return { ...facts, items: isKnown ? facts.items.map((old) => (old.key === item.key ? item : old)) : [...facts.items, item] };
    }
    case 'gone': return { ...facts, items: facts.items.filter(({ key }) => key !== event.key) };
    default: return facts;
  }
}

/** The shell's own reader of the connections with assistants. The page never sees these. */
export class Assistants {
  private readonly started = new Map<string, { source: Source; stop: () => void }>();
  private readonly listeners = new Set<() => void>();
  private facts: ReadonlyMap<string, AssistantFacts> = new Map();
  private inFront = true;

  /** By connection. */
  now = (): ReadonlyMap<string, AssistantFacts> => this.facts;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  use(sources: ReadonlyMap<string, Source>): void {
    for (const [id, { source, stop }] of this.started) {
      if (sources.get(id) === source) continue;
      this.started.delete(id);
      stop();
      this.keep((facts) => facts.delete(id));
    }
    for (const [id, source] of sources) {
      if (this.started.has(id)) continue;
      this.keep((facts) => facts.set(id, NOTHING));
      const off = source.on((event) => {
        const before = this.facts.get(id);
        const after = before && next(before, event);
        if (after && after !== before) this.keep((facts) => facts.set(id, after));
      });
      this.started.set(id, { source, stop: () => { off(); source.stop(); } });
      source.front(this.inFront);
      source.start();
    }
  }

  front(on: boolean): void {
    this.inFront = on;
    for (const { source } of this.started.values()) source.front(on);
  }

  private keep(change: (facts: Map<string, AssistantFacts>) => unknown): void {
    const facts = new Map(this.facts);
    change(facts);
    this.facts = facts;
    for (const listener of [...this.listeners]) listener();
  }
}
