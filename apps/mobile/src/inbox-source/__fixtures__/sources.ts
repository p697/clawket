import type { AgentAdapter, ChatMessage, SessionHistory } from '@clawket/agent-protocol';
import type { Access, SourceEvent } from '@clawket/inbox';

import { flush, started } from '../../connection/__fixtures__/live-connections';
import { PhoneSources, sourceIdOf } from '../index';

export const MAIN = 'agent:main:main';
export const FULL: Access = { full: true, canAdd: true, rules: [] };

/** Everything but what a settled promise needs, so that a test decides about time. */
export const fakeTime = () => jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'nextTick'] });

/** In small steps: a timer that starts another one in a promise is still on time. */
export async function pass(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 50) {
    jest.advanceTimersByTime(Math.min(left, 50));
    await flush(20);
  }
  await flush();
}

export type Of<T extends SourceEvent['t']> = Extract<SourceEvent, { t: T }>;

/** The sources over stand-in computers, and what each of them told. */
export async function setUp(options: Parameters<typeof started>[0] = {}, settings: ConstructorParameters<typeof PhoneSources>[1] = {}) {
  const harness = await started({ now: () => Date.now(), ...options });
  const sources = new PhoneSources(harness.coordinator, settings);
  sources.surround({ access: FULL });
  const events = new Map<string, SourceEvent[]>();
  const source = (id: string) => sources.all().find((one) => one.id === sourceIdOf(id))!;
  const open = async (...ids: string[]) => {
    for (const id of ids) {
      const seen: SourceEvent[] = [];
      events.set(id, seen);
      source(id).on((event) => seen.push(event));
      source(id).start();
    }
    await flush(200);
  };
  const seen = <T extends SourceEvent['t']>(id: string, t: T) => events.get(id)!.filter((event): event is Of<T> => event.t === t);
  const forget = () => events.forEach((list) => list.splice(0));
  const told = (id: string) => events.get(id)!.map((event) => event.t === 'down' ? `down ${event.why}` : event.t);
  const end = async () => {
    sources.dispose();
    await harness.coordinator.stop();
    expect(harness.misplacedWrites).toEqual([]);
  };
  return { ...harness, end, forget, open, seen, source, sources, told };
}

/** What a computer knows of one conversation. It pages with a cursor, or by telling the last so many. */
export class Told {
  messages: ChatMessage[];
  activeRun?: SessionHistory['activeRun'];
  sessionId = 'first';
  /** Each request, with whether the connection was in use. */
  readonly reads: { cursor?: string; limit?: number; inUse: boolean }[] = [];
  /** Set to answer by hand. */
  gate?: { release: () => void }[];
  broken = false;

  constructor(messages: ChatMessage[] = [], readonly cursors = true) {
    this.messages = messages;
  }

  page(key: string, { cursor, limit = 50 }: { cursor?: string; limit?: number } = {}): SessionHistory {
    const end = cursor ? Number(cursor) : this.messages.length;
    const start = Math.max(0, end - limit);
    return {
      key,
      sessionId: this.sessionId,
      messages: this.messages.slice(start, end),
      hasActiveRun: this.activeRun !== undefined,
      ...(this.activeRun ? { activeRun: { ...this.activeRun } } : {}),
      ...(this.cursors ? { pagination: 'cursor' as const, ...(start > 0 ? { nextCursor: String(start) } : {}) } : {}),
    };
  }

  /** For `harness.prepare`. */
  serve = (inUse: (adapter: AgentAdapter) => boolean, only?: string) => (adapter: AgentAdapter): void => {
    Object.assign(adapter, {
      loadSession: async (key: string, options?: { cursor?: string; limit?: number }) => {
        this.reads.push({ ...options, inUse: inUse(adapter) });
        // What it knew when it was asked.
        const page = only === undefined || only === key ? this.page(key, options) : { key, messages: [], hasActiveRun: false };
        if (this.gate) await new Promise<void>((release) => { this.gate!.push({ release }); });
        if (this.broken) throw new Error('no answer');
        return page;
      },
    });
  };
}
