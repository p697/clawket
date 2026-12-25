import type { ChatMessage } from '@clawket/agent-protocol';
import type { Delivered, Turn } from '@clawket/inbox';

import type { Letter } from './queue';

const MOST_KEPT = 50;
/** The program that has the conversation takes a message out of its queue in its own time. */
const TAKEN_WITHIN_MS = 10_000;

interface Entry {
  letter: Letter;
  to: Exclude<Delivered, 'waiting' | 'unsure'>;
  at: number;
  /** The run it was to guide. */
  runId?: string;
  /** The rows that were there before it. Absent where the conversation was not read: then no row is guessed. */
  before?: ReadonlySet<string>;
  /** The row that is this message. */
  row?: string;
  /** Its run is over. */
  endedAt?: number;
  /** The history had no row for it when nothing ran any more. A command such as `/compact` never gets one. */
  isMissed?: true;
}

/** OpenClaw writes its user rows down under the key of the send with this ending. */
const nameOf = ({ idempotencyKey }: ChatMessage): string | undefined => idempotencyKey?.replace(/:user$/, '');

/** The nonces of the user rows. */
export const noncesIn = (messages: readonly ChatMessage[]): Set<string> =>
  new Set(messages.flatMap((message) => (message.role === 'user' ? nameOf(message) ?? [] : [])));

/**
 * Which row of a conversation is which message of this phone. A backend that keeps the nonce says so. For any
 * other row it is the order: the first new one after the acceptance. No text is ever compared.
 */
export class Accepted {
  private readonly bySession = new Map<string, Entry[]>();

  add(session: string, entry: Pick<Entry, 'at' | 'before' | 'letter' | 'runId' | 'to'>): void {
    // The next new row is this one's.
    const known = this.of(session).filter(({ isMissed, row }) => !isMissed || row !== undefined);
    this.bySession.set(session, [...known, entry].slice(-MOST_KEPT));
  }

  /** The messages with their nonces, and what was accepted and is not among them yet. */
  read(session: string, messages: readonly ChatMessage[]): { messages: ChatMessage[]; ahead: Turn[] } {
    this.match(session, messages);
    const nonces = new Map(this.of(session).flatMap(({ letter, row }) => (row === undefined ? [] : [[row, letter.nonce]])));
    return {
      messages: messages.map((message) => {
        const nonce = message.role === 'user' ? nonces.get(message.id) ?? nameOf(message) : message.idempotencyKey;
        return nonce === message.idempotencyKey ? message : { ...message, idempotencyKey: nonce };
      }),
      ahead: this.of(session).flatMap(({ endedAt, letter, row, to }): Turn[] => (
        to === 'sent' || row !== undefined || endedAt !== undefined ? [] : [{
          id: `ahead:${letter.nonce}`,
          reply: [],
          me: { text: letter.text, at: letter.createdAt, nonce: letter.nonce, wait: to },
        }])),
    };
  }

  /** What guided this run and has not been seen stops waiting for it. */
  endRun(session: string, runId: string, at: number): void {
    for (const entry of this.of(session)) if (entry.runId === runId) entry.endedAt ??= at;
  }

  /** The Agent gave its unread input back. The guidance of that run that never appeared is what it is made of. */
  giveBack(session: string, runId: string): string[] {
    const unseen = (entry: Entry) => entry.to === 'steered' && entry.runId === runId && entry.row === undefined;
    const back = this.of(session).filter(unseen).map(({ letter }) => letter.nonce);
    this.keep(session, (entry) => !unseen(entry));
    return back;
  }

  /**
   * The conversation was read when nothing ran, asked for at `askedAt`. Guidance that is not there now does not
   * come any more. What was in the queue of an official app may have been removed there: those are returned.
   */
  idle(session: string, messages: readonly ChatMessage[], askedAt: number): Letter[] {
    this.match(session, messages);
    const unseen = this.of(session).filter(({ row }) => row === undefined);
    for (const entry of unseen) if (entry.to === 'sent' && entry.at < askedAt) entry.isMissed = true;
    const gone = new Set(unseen.filter(({ at, endedAt, to }) => (
      to === 'official' ? at + TAKEN_WITHIN_MS < askedAt : to === 'steered' && endedAt !== undefined && endedAt <= askedAt)));
    this.keep(session, (entry) => !gone.has(entry));
    return [...gone].flatMap(({ before, letter, to }) => (to === 'official' && before ? [letter] : []));
  }

  /** The conversation is gone, or begins anew. */
  forget(session: string): void {
    this.bySession.delete(session);
  }

  clear(): void {
    this.bySession.clear();
  }

  private match(session: string, messages: readonly ChatMessage[]): void {
    const entries = this.of(session);
    if (!entries.length) return;
    const users = messages.flatMap((message, index) => (message.role === 'user' ? [{ id: message.id, index, nonce: nameOf(message) }] : []));
    const named = new Map(users.map(({ id, nonce }) => [nonce, id]));
    for (const entry of entries) entry.row = named.get(entry.letter.nonce) ?? entry.row;
    const known = new Set(entries.map(({ row }) => row));
    for (const entry of entries) {
      const { before, row } = entry;
      if (row !== undefined || !before) continue;
      // Older pages may have been read since. Only what comes after the rows of that moment is new.
      const last = messages.findLastIndex(({ id }) => before.has(id));
      if (last < 0 && before.size) continue;
      const next = users.find(({ id, index, nonce }) => nonce === undefined && index > last && !known.has(id));
      if (!next) continue;
      entry.row = next.id;
      known.add(next.id);
    }
  }

  private of(session: string): Entry[] {
    return this.bySession.get(session) ?? [];
  }

  private keep(session: string, fits: (entry: Entry) => boolean): void {
    this.bySession.set(session, this.of(session).filter(fits));
  }
}
