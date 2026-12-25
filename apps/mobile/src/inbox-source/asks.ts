import type { AgentQuestion, SessionUpdate } from '@clawket/agent-protocol';
import type { Ask } from '@clawket/inbox';

import { agentIdFromSessionKey } from '../chat/agentActivity';
import { inferChildSessionOwnership } from '../chat/childSessionActivity';
import { requestKind } from '../chat/inbox-status';
import { requestExpired } from '../chat/request-deadline';
import type { ConnectionReader, RosterConnectionGroup, Waiting } from '../connection';
import { resolveCronRunSessionKey } from '../connection/adapters/cron-run-content';
import { askOfApproval, askOfQuestion } from './ask-shapes';
import { isSubAgent } from './items';

/** Conversations whose lists are read one by one, where a backend has no list of all. */
const MOST_LISTS = 32;
const RETRY_AFTER_MS = 10_000;
const ALL = Symbol('every conversation');
type Where = string | typeof ALL;

/** A request with what an answer needs: which operation takes it, and under which key. */
export interface PendingAsk {
  ask: Ask;
  of: 'question' | 'exec' | 'plugin';
  /** A question with fields of its own. Any other takes one value. */
  form?: boolean;
  /** As the backend names it. Absent: the Agent's standing conversation. */
  session?: string;
  /** Whose request it is, when the backend names no conversation. */
  agentId?: string;
}
type Entry = PendingAsk & { heard: number };

const pendingOf = (question: AgentQuestion): PendingAsk => (
  { ask: askOfQuestion(question), of: 'question', form: question.kind === 'form' });

const entryKey = (of: PendingAsk['of'], id: string): string => (of === 'question' ? 'question ' : 'approval ') + id;

/** The conversation that shows a request: a sub-agent's is its parent, a scheduled run's its job. */
export function ownerOf({ agentId, session }: Pick<PendingAsk, 'agentId' | 'session'>, group: RosterConnectionGroup | undefined): string | undefined {
  const agents = group?.agents ?? [];
  if (!session) {
    return (agents.find(({ agent }) => agent.agentId === agentId) ?? agents.find(({ agent }) => agent.isMain) ?? agents[0])
      ?.agent.mainSessionKey || undefined;
  }
  const known = new Map(agents.flatMap(({ sessions }) => sessions.map((row) => [row.key, row])));
  let key = session;
  let row = known.get(key);
  // Up to whoever handed out the work. Ordinary conversations can have a parent too, and keep what they ask.
  for (let steps = 0; steps < 8 && row && isSubAgent(row) && row.parentSessionKey; steps += 1) {
    key = row.parentSessionKey;
    row = known.get(key);
  }
  if (row ? isSubAgent(row) : key.includes(':subagent:')) {
    const child = row?.agentId ?? agentIdFromSessionKey(key);
    const parents = [...agents.map(({ agent }) => agent.mainSessionKey), ...known.keys()]
      .filter((candidate) => candidate !== key && child && inferChildSessionOwnership(candidate, child, key));
    // The closest one: a sub-agent of a conversation, before one of the Agent.
    key = parents.sort((a, b) => b.length - a.length)[0]
      ?? agents.find(({ agent }) => agent.agentId === child)?.agent.mainSessionKey ?? key;
  }
  return resolveCronRunSessionKey(key) ?? key;
}

export interface AsksDeps {
  reader: () => ConnectionReader | null;
  group: () => RosterConnectionGroup | undefined;
  now: () => number;
  changed: () => void;
}

/** Every request of one connection that waits for the user, whichever conversation is on screen. */
export class Asks {
  private readonly entries = new Map<string, Entry>();
  /** When a request was last heard to be settled. An older list may still name it. */
  private readonly settled = new Map<string, number>();
  private readonly attention = new Map<string, string | undefined>();
  private readonly wanted = new Set<Where>();
  private readonly retries = new Set<ReturnType<typeof setTimeout>>();
  private clock = 0;
  /** The socket whose lists are being read. */
  private reading: number | null = null;
  private expiry?: ReturnType<typeof setTimeout>;
  private shown?: { group: RosterConnectionGroup | undefined; byRow: ReadonlyMap<string, readonly Ask[]> };

  constructor(private readonly deps: AsksDeps) {}

  /** A new socket: nothing from before counts any more. */
  connected(): void {
    this.clear();
    this.follow();
    this.refresh(ALL);
  }

  clear(): void {
    this.entries.clear();
    this.settled.clear();
    this.attention.clear();
    this.wanted.clear();
    this.retries.forEach(clearTimeout);
    this.retries.clear();
    clearTimeout(this.expiry);
    this.reading = null;
    this.shown = undefined;
  }

  /** By the conversation that shows them. The same lists come back until something changes. */
  byRow(): ReadonlyMap<string, readonly Ask[]> {
    const group = this.deps.group();
    if (this.shown && this.shown.group === group) return this.shown.byRow;
    const byRow = new Map<string, Ask[]>();
    for (const entry of this.entries.values()) {
      const owner = ownerOf(entry, group);
      if (owner) byRow.set(owner, [...byRow.get(owner) ?? [], entry.ask]);
    }
    this.shown = { group, byRow };
    return byRow;
  }

  /** One that still waits in the conversation that shows it. */
  pending(session: string, id: string): PendingAsk | undefined {
    const { group, now } = this.deps;
    return [...this.entries.values()].find((entry) => (
      entry.ask.id === id && !requestExpired(entry.ask.until, now()) && ownerOf(entry, group()) === session));
  }

  /** The Agent took an answer. Its own word for that may come later. */
  answered({ ask, of }: PendingAsk): void {
    this.settle(entryKey(of, ask.id));
  }

  /** Reads a list again when the state of a conversation says that something was asked or answered elsewhere. */
  follow(): void {
    const first = this.attention.size === 0;
    for (const { sessions } of this.deps.group()?.agents ?? []) {
      for (const { attention, key } of sessions) {
        const kind = requestKind(attention);
        const before = this.attention.get(key);
        this.attention.set(key, kind);
        if (!first && before !== kind) this.refresh(key);
      }
    }
  }

  /** True when the update was a request or settled one. */
  observe(update: SessionUpdate): boolean {
    switch (update.type) {
      case 'question_requested':
        this.add({ ...pendingOf(update.question), session: update.sessionKey });
        return true;
      case 'approval_requested': {
        const { agentId, approval, sessionKey } = update;
        if (approval.kind === 'pair') return false;
        this.add({ ask: askOfApproval(approval), of: approval.kind, session: sessionKey, agentId });
        return true;
      }
      case 'question_resolved':
        this.settle(entryKey('question', update.questionId));
        return true;
      case 'approval_resolved':
        if (update.kind === 'pair') return false;
        this.settle(entryKey('exec', update.approvalId));
        return true;
      case 'run_finished':
        if ([...this.entries.values()].some(({ session }) => session === update.sessionKey)) this.refresh(update.sessionKey);
        return false;
      default:
        return false;
    }
  }

  refresh(where: Where): void {
    this.wanted.add(where);
    const reader = this.deps.reader();
    if (reader && this.reading !== reader.generation) void this.read(reader);
  }

  private add(entry: PendingAsk): void {
    this.entries.set(entryKey(entry.of, entry.ask.id), { ...entry, heard: ++this.clock });
    this.change();
  }

  private settle(key: string): void {
    this.settled.set(key, ++this.clock);
    if (this.entries.delete(key)) this.change();
  }

  private change(): void {
    const now = this.deps.now();
    for (const [key, { ask }] of this.entries) if (requestExpired(ask.until, now)) this.entries.delete(key);
    clearTimeout(this.expiry);
    const next = Math.min(...[...this.entries.values()].map(({ ask }) => ask.until ?? Infinity));
    // A timer holds at most 24.8 days.
    if (next < Infinity) this.expiry = setTimeout(() => this.change(), Math.min(next - now, 2 ** 31 - 1));
    this.shown = undefined;
    this.deps.changed();
  }

  /** One list after the other. A newer socket ends it, whatever this one still waits for. */
  private async read(reader: ConnectionReader): Promise<void> {
    const { approvals, generation, questions } = reader;
    this.reading = generation;
    while (this.reading === generation && this.wanted.size) {
      const [where] = this.wanted;
      this.wanted.delete(where!);
      await this.readList(generation, where!, 'question', questions, ({ question, sessionKey }) => (
        { ...pendingOf(question), session: sessionKey || undefined }));
      await this.readList(generation, where!, 'approval', approvals, ({ approval, sessionKey }) => (
        { ask: askOfApproval(approval), of: approval.kind, session: sessionKey || undefined }));
    }
    if (this.reading === generation) this.reading = null;
  }

  private async readList<T>(
    generation: number,
    where: Where,
    kind: 'question' | 'approval',
    { all, of }: Waiting<T> = {},
    shape: (row: T) => PendingAsk,
  ): Promise<void> {
    if (this.reading !== generation) return;
    if (!all && where === ALL) {
      for (const session of of ? this.waiting() : []) await this.readList(generation, session, kind, { of }, shape);
      return;
    }
    const since = this.clock;
    try {
      const rows = all ? await all() : of ? await of(where as string) : [];
      if (this.reading !== generation) return;
      this.accept(kind, all ? ALL : where, rows.map(shape), since);
    } catch {
      if (this.reading !== generation) return;
      const retry = setTimeout(() => {
        this.retries.delete(retry);
        this.refresh(where);
      }, RETRY_AFTER_MS);
      this.retries.add(retry);
    }
  }

  /** What the list says, except for what was heard while it was on its way. */
  private accept(kind: 'question' | 'approval', where: Where, rows: PendingAsk[], since: number): void {
    const before = JSON.stringify([...this.entries.values()].map(({ ask }) => ask));
    for (const [key, { heard, session }] of this.entries) {
      if (key.startsWith(kind) && heard <= since && (where === ALL || session === where)) this.entries.delete(key);
    }
    for (const row of rows) {
      const key = entryKey(row.of, row.ask.id);
      if ((this.settled.get(key) ?? 0) <= since && !this.entries.has(key)) this.entries.set(key, { ...row, heard: since });
    }
    if (JSON.stringify([...this.entries.values()].map(({ ask }) => ask)) !== before) this.change();
  }

  /** Where the list of conversations says that something waits or runs. */
  private waiting(): string[] {
    const rows = this.deps.group()?.agents.flatMap(({ sessions }) => sessions) ?? [];
    return rows
      .filter(({ archived, attention, hasActiveRun }) => !archived && (requestKind(attention) || hasActiveRun))
      .slice(0, MOST_LISTS)
      .map(({ key }) => key);
  }
}
