import { failureOf, innerKey, type AgentId, type Quota } from '@clawket/inbox';
import type { Asks } from './asks';
import type { Audience } from './audience';
import type { Backend, BackendEvent, RunUpdate } from './backend';
import type { Convs } from './conv';
import type { Deliver } from './deliver';
import { WRITTEN_WITHIN } from './lane';
import type { List } from './list';
import type { Aside } from './patience';
import type { Rounds } from './rounds';
import type { Runs } from './runs';
import type { Queue } from './store/queue';
import type { State } from './store/state';

interface EarParts {
  list: List;
  runs: Runs;
  asks: Asks;
  convs: Convs;
  deliver: Deliver;
  audience: Audience;
  rounds: Rounds;
  queue: Queue;
  state: State;
  aside: Aside;
}

/** What the Agents tell by themselves, and what it changes. */
export class Ear {
  constructor(private readonly parts: EarParts) {}

  hear(backend: Backend, event: BackendEvent): void {
    const { agent } = backend;
    switch (event.type) {
      case 'seat':
        return this.seated(backend);
      case 'changed':
        return this.parts.rounds.refreshSoon(agent);
      case 'confirmation': {
        const key = innerKey(agent, event.sessionKey);
        const found = this.parts.list.find(key);
        if (!found) return;
        const { unconfirmed: _, ...other } = found.row.holding;
        found.lane.hold(event.sessionKey, event.required ? { ...other, unconfirmed: {} } : other);
        this.parts.convs.way(key);
        if (!event.required) this.parts.deliver.look();
        return;
      }
      case 'quota':
        return this.keepQuota(agent, event.quota);
      case 'asked':
        return this.parts.asks.add(innerKey(agent, event.sessionKey), event.ask, event.lasts);
      case 'settled':
        return this.parts.asks.settle(event.askId);
      default:
        return this.heardRun(agent, innerKey(agent, event.sessionKey), event);
    }
  }

  private seated(backend: Backend): void {
    const { agent, seat } = backend;
    if (seat.state !== 'ready' && seat.state !== 'connecting') {
      // Nobody can tell how these runs ended, so nothing that waited for them goes out.
      for (const key of this.parts.runs.drop((key) => key.startsWith(`${agent}:`))) {
        this.parts.queue.hold(key);
        this.parts.asks.end(key);
        this.parts.list.publish(key);
        this.parts.convs.live(key, undefined);
        this.parts.convs.changed(key);
      }
    }
    this.parts.rounds.refreshSoon(agent);
    this.parts.audience.hostChanged();
  }

  private heardRun(agent: AgentId, key: string, update: RunUpdate): void {
    if (update.type === 'run_started') {
      const isNew = this.parts.runs.begin(key, update.runId, update.there);
      // The list may not know the conversation yet.
      if (isNew && !this.parts.list.find(key)) this.parts.rounds.refreshSoon(agent);
      if (isNew) this.parts.convs.way(key);
    } else if (update.type === 'run_finished') this.ended(agent, key, update);
    else this.parts.runs.hear(key, update);
  }

  private ended(agent: AgentId, key: string, update: Extract<RunUpdate, { type: 'run_finished' }>): void {
    const { message, runId, stopReason, terminalMessage } = update;
    if (this.parts.runs.isOver(key, runId)) return;
    const run = this.parts.runs.end(key, runId);
    const found = this.parts.list.find(key);
    const reply = message?.artifactDisplayText ?? message?.content ?? run?.words ?? '';
    // A newer run goes on, so how this one ended says nothing about the conversation.
    const hadAsks = !this.parts.runs.get(key) && this.parts.asks.end(key);
    if (!this.parts.runs.get(key)) {
      found?.lane.endRun(found.session);
      const words = typeof reply === 'string' ? reply : '';
      const isOpen = found?.row.channels;
      this.parts.list.verdicts.tell(key, stopReason === 'cancelled' ? 'stopped' : words && stopReason === 'end_turn' ? { reply: words } : undefined, isOpen);
      // Then its history is written, and nobody has to wait for the next round.
      if (isOpen) setTimeout(() => this.parts.rounds.refreshSoon(agent), WRITTEN_WITHIN).unref();
      const { state } = this.parts;
      if (stopReason !== 'error') state.forgive(key);
      else {
        const line = update.failed ?? (terminalMessage && failureOf(terminalMessage, found?.lane.backend.seat.name ?? agent)) ?? { say: 'stop.error' };
        state.set({ failed: { ...state.now.failed, [key]: { at: Date.now(), line } } });
      }
    }
    // First, because from the next change of the list on a waiting message counts as merely free.
    this.parts.deliver.finished(key, update, run !== undefined && !run.live.there);
    if (hadAsks) this.parts.convs.way(key, true);
    const item = this.parts.list.publish(key);
    if (item) this.parts.audience.tell(key, { t: 'done', key, state: item.state, line: item.line });
    this.parts.aside('conv', this.parts.convs.end(key, run?.words ?? ''));
    this.parts.rounds.refreshSoon(agent);
  }

  /** Kept, because an account may only tell it with a reply. */
  keepQuota(agent: AgentId, now: Quota[]): void {
    const { state } = this.parts;
    state.set({ quota: { ...state.now.quota, [agent]: { at: Date.now(), now } } });
    this.parts.audience.hostChanged();
  }
}
