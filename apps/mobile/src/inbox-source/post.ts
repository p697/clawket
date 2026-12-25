import type { BackendKind, ChatMessage, PromptInput } from '@clawket/agent-protocol';
import type { Route, Say } from '@clawket/inbox';

import { claimConversation, onConversationOwnerChange, type ConversationClaim } from '../chat/conversation-owner';
import { messageQueueScopeKey } from '../chat/messageQueue';
import { beginSend, sendRecord, settleSend, withdrawSend } from '../chat/send-ledger';
import { classifySendError } from '../chat/send-outcome';
import { runtimeSettingsStatus } from '../connection/runtime-settings-status';
import type { PendingImage } from '../types/chat';
import type { Accepted } from './accepted';
import type { Errand, Loan, SourceBroker } from './broker';
import type { SourceCoordinator } from './connection';
import { attachmentsFor } from './letter';
import type { Letter } from './queue';
import {
  HANDLED,
  OFFLINE,
  refuse,
  TOO_LARGE,
  UNSUPPORTED,
  whyNotSent,
  whyQueueRefused,
  whyRunRefused,
  whyThrown,
  type Names,
} from './refusals';
import type { Row, Rows } from './rows';
import type { Taken } from './taken';

/** What only the shell can do for a message. */
export interface SendTools {
  /** Attachments with their bytes, small enough to send. Rejects when one is gone. */
  prepare(images: readonly PendingImage[]): Promise<PendingImage[]>;
  /** What stands for the words of a message that is only attachments. */
  wordless(images: readonly PendingImage[]): string;
}

/** How a message goes to the Agent: as one of its own, into the run in progress, or through the Agent's own queue. */
export type Way = 'send' | 'steer' | 'official';

/** `refused`: the computer has it and provably did not hand it to the Agent. */
export type Posted = { to: 'sent'; runId: string } | { to: 'steered' | 'official' | 'unsure' } | { refused: Say };
/** `denied`: the same, but the message goes back to whoever sent it instead of being held. */
type Outcome = Posted | { denied: Say };
interface Call {
  go: () => Promise<Outcome>;
  failed: (error: unknown) => Outcome;
}

export interface PostDeps {
  connectionId: string;
  backend: BackendKind;
  now: () => number;
  up: () => boolean;
  agentName: () => string;
  rows: Rows;
  taken: Taken;
  accepted: Accepted;
  broker: Pick<SourceBroker, 'withActive'>;
  coordinator: Pick<SourceCoordinator, 'markPromptSucceeded'>;
  /** The messages of the conversation on screen as far as the backend has told them. */
  messages: (session: string) => readonly ChatMessage[] | undefined;
  /** What the computer said, before anything that waits can go because of it. */
  posted: (session: string, letter: Letter, posted: Posted) => void;
  tools: SendTools;
  /** What has to be done with the conversation right before a message goes there. Throws why it cannot go. */
  before?: (loan: Loan, row: Row) => Promise<void>;
}

export interface Order {
  errand: Errand;
  /**
   * Called when the request can go out, with the route of that moment. Undefined: it has to wait. Throws the
   * refusal of a message that cannot go at all.
   */
  way: (route: Route, row: Row) => Way | undefined;
  /** The ledger has it already, because its conversation was made for it. */
  begun?: true;
  /** What the user chose for this message. Throws why it cannot go. */
  before?: PostDeps['before'];
  /** The last look before the ledger. False: something else has become of the message. */
  start?: () => boolean;
}

/**
 * The only place that gives an Agent a message. Whatever happens, one nonce goes out once: the ledger has it
 * before the request is written, and from then on only evidence says what became of it.
 */
export class Post {
  private readonly claims = new Map<string, ConversationClaim>();
  private readonly flights = new Map<string, Promise<unknown>>();
  private isClaiming = false;
  private isOpen = false;

  constructor(private readonly deps: PostDeps) {}

  scopeKey(session: string): string {
    return messageQueueScopeKey(this.deps.connectionId, session);
  }

  /** The row a command is for. `find`: one that is not in the list. */
  row(key: string, find: () => Row | undefined = () => this.deps.rows.find(key)): Row {
    if (!this.deps.up()) return refuse(OFFLINE);
    const row = find() ?? refuse({ say: 'route.gone' });
    return row.level === 'open' ? row : refuse({ say: 'error.locked' });
  }

  names({ descriptor }: Row): Names {
    const agent = this.deps.agentName();
    return { agent, app: descriptor?.continuationHolderApp ?? agent };
  }

  /** False while a native Thread is there: it sends, and nobody else does. */
  owns(session: string): boolean {
    return this.isOpen && this.claim(session).owns();
  }

  /** Neither a native Thread nor another message is in the way. */
  private isFree(session: string): boolean {
    return this.owns(session) && !this.deps.taken.has(session);
  }

  private claim(session: string): ConversationClaim {
    const known = this.claims.get(session);
    if (known) return known;
    this.isClaiming = true;
    const claim = claimConversation(this.scopeKey(session), 'source');
    this.isClaiming = false;
    this.claims.set(session, claim);
    return claim;
  }

  /** `changed`: a Thread came or went. Returns what ends it all. */
  start(changed: () => void): () => void {
    this.isOpen = true;
    const end = onConversationOwnerChange(() => {
      if (!this.isClaiming) changed();
    });
    return () => {
      this.isOpen = false;
      end();
      const claims = [...this.claims.values()];
      this.claims.clear();
      for (const claim of claims) claim.release();
    };
  }

  /** Resolves once the answer to a message on its way there is in. */
  async settled(session: string): Promise<void> {
    await this.flights.get(session)?.catch(() => undefined);
  }

  /** Undefined: it has not been sent and has to wait. Rejects with `Refused` when it never left this phone. */
  async hand(key: string, letter: Letter, order: Order): Promise<Posted | undefined> {
    const { broker, connectionId, tools } = this.deps;
    const before = order.before ?? this.deps.before;
    const images = letter.images.length ? await tools.prepare(letter.images).catch(() => []) : [];
    // After a restart a message knows its files by their copies on this phone, and those can be gone.
    if (images.length < letter.images.length || images.some(({ base64 }) => !base64)) return refuse({ say: 'error.uploadGone' });
    return broker.withActive(connectionId, async (loan) => {
      const row = this.row(key);
      if (before && order.way(this.deps.rows.standing(row).route, row) === 'send' && this.isFree(row.session)) {
        await before(loan, row);
        this.refuseLapsed(loan);
      }
      return this.put(loan, key, letter, images, order);
    }, { errand: order.errand });
  }

  /** Choosing a model can take longer than a loan lasts. The message has not gone and can go again. */
  private refuseLapsed(loan: Loan): void {
    try {
      void loan.adapter;
    } catch {
      refuse(OFFLINE);
    }
  }

  /** Without a pause up to the request: the route it is decided by is the one of the moment it goes out. */
  private async put(loan: Loan, key: string, letter: Letter, images: readonly PendingImage[], { begun, errand, start, way }: Order): Promise<Posted | undefined> {
    const { accepted, messages, now, rows, taken } = this.deps;
    const row = this.row(key);
    const { session } = row;
    if (!this.isFree(session)) return undefined;
    const how = way(rows.standing(row).route, row);
    if (!how) return undefined;
    const call = this.callOf(how, loan, row, letter, images);
    if (start && !start()) return undefined;
    const told = messages(session);
    const entry = { letter, at: now(), ...(told ? { before: new Set(told.map(({ id }) => id)) } : {}) };
    const runId = how === 'steer' ? rows.runOf(row) : undefined;
    if (how === 'send') taken.begin(session);
    const flight = this.dispatch(loan, row, letter, call, begun);
    if (how === 'send') this.flights.set(session, flight);
    try {
      const posted = await flight;
      if ('to' in posted && posted.to !== 'unsure') {
        accepted.add(session, { ...entry, to: posted.to, ...(runId ? { runId } : {}) });
        // Whoever answers has read what is there. A message that waited goes also when nobody looks.
        if (errand === 'command') this.markRead(row, entry.at);
      }
      this.deps.posted(session, letter, posted);
      if ('runId' in posted) taken.accepted(session, posted.runId);
      return posted;
    } finally {
      if (this.flights.get(session) === flight) this.flights.delete(session);
      if (how === 'send') taken.settled(session);
    }
  }

  private callOf(how: Way, { adapter }: Loan, row: Row, letter: Letter, images: readonly PendingImage[]): Call {
    const { key } = this.deps.rows.scopeOf(row);
    const names = this.names(row);
    if (how === 'steer') {
      const runId = this.deps.rows.runOf(row);
      if (!adapter.steer || !runId) return refuse(UNSUPPORTED);
      return {
        go: () => adapter.steer!(key, runId, letter.text).then(() => ({ to: 'steered' })),
        failed: (error) => {
          const why = whyRunRefused(error, names);
          return why ? { denied: why } : { to: 'unsure' };
        },
      };
    }
    if (how === 'official') {
      if (!adapter.queuePrompt) return refuse(UNSUPPORTED);
      return {
        go: async () => {
          const receipt = await adapter.queuePrompt!(key, letter.text, letter.nonce);
          if (receipt.status === 'rejected') return { denied: whyQueueRefused(receipt, names) };
          return { to: receipt.status === 'queued' ? 'official' : 'unsure' };
        },
        failed: () => ({ to: 'unsure' }),
      };
    }
    const attachments = attachmentsFor([...images], adapter.capabilities);
    const input: PromptInput = {
      text: letter.text || this.deps.tools.wordless(images),
      ...(attachments ? { attachments } : {}),
      ...(letter.skill ? { skillId: letter.skill } : {}),
      idempotencyKey: letter.nonce,
    };
    try {
      adapter.validatePrompt?.(key, input);
    } catch (error) {
      return refuse(whyThrown(error));
    }
    return {
      go: () => adapter.prompt(key, input).then(({ runId }) => ({ to: 'sent', runId })),
      failed: (error) => {
        const outcome = classifySendError(error, adapter.capabilities);
        if (outcome === 'unsure') return { to: 'unsure' };
        if (outcome === 'permissions') runtimeSettingsStatus.requirePermissions(this.deps.connectionId, row.session);
        const why = whyNotSent(outcome, names);
        // Waiting does not make it smaller.
        return why === TOO_LARGE ? { denied: why } : { refused: why };
      },
    };
  }

  private async dispatch(loan: Loan, { session }: Row, letter: Letter, { failed, go }: Call, begun = false): Promise<Posted> {
    const scope = this.scopeKey(session);
    const { nonce } = letter;
    if (begun) {
      if (sendRecord(this.deps.connectionId, nonce)?.state !== 'started') return refuse(HANDLED);
    // The phone could not write it down, or it has been sent or let go before.
    } else if (!beginSend(scope, letter)) return refuse({ say: 'error.other' });
    let answer: Promise<Outcome>;
    try {
      answer = go();
    } catch (error) {
      withdrawSend(scope, nonce);
      return refuse(whyThrown(error));
    }
    loan.written();
    const outcome = await answer.catch(failed);
    // Let go of while it was on its way: only a proof that it arrived says more than that.
    const isClosed = sendRecord(this.deps.connectionId, nonce)?.state === 'closed';
    if ('to' in outcome) {
      if (!isClosed || outcome.to !== 'unsure') settleSend(scope, nonce, outcome.to);
      return outcome;
    }
    if (!isClosed) withdrawSend(scope, nonce);
    return 'denied' in outcome ? refuse(outcome.denied) : outcome;
  }

  private markRead(row: Row, at: number): void {
    const { connectionId, coordinator } = this.deps;
    const { descriptor, session } = row;
    void coordinator.markPromptSucceeded({
      connectionId,
      key: descriptor?.key ?? session,
      updatedAt: descriptor?.updatedAt ?? null,
      lastActivityAt: descriptor?.lastActivityAt,
    }, at).catch(() => undefined);
  }
}
