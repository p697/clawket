import type { ChatMessage, SessionHistory, SessionUpdate } from '@clawket/agent-protocol';
import type { Params, Result, Say, SourceEvent } from '@clawket/inbox';

import { Accepted } from './accepted';
import { Answer } from './answer';
import type { Asks } from './asks';
import type { SourceBroker } from './broker';
import type { SavedConnection, SourceCoordinator } from './connection';
import type { Conversations } from './conversations';
import { Create } from './create';
import type { Listing } from './listing';
import type { LiveRuns } from './live';
import { Manage } from './manage';
import { Models } from './models';
import { Post, type SendTools } from './post';
import { QueueRunner } from './queue-runner';
import type { SendReport } from './report';
import type { Rows } from './rows';
import { Send, type SendDeps } from './send';
import { Stop } from './stop';
import { Taken } from './taken';

type Written = 'answer' | 'create' | 'fate' | 'forget' | 'release' | 'send' | 'stop' | 'unqueue';
type Handlers = { [C in Written]: (params: Params<C>) => Promise<Result<C>> } & Manage['handlers'] & Models['handlers'];

/** What a source needs to write. The shell gives the last two. */
export interface WriteTools {
  broker: Pick<SourceBroker, 'withActive'>;
  coordinator: Pick<SourceCoordinator, 'markPromptSucceeded' | 'markSessionOpened' | 'refreshRoster'>;
  send?: SendTools;
  report?: SendReport;
}

export interface WritingDeps extends Pick<SendDeps, 'agentName' | 'backend' | 'capabilities' | 'connectionId' | 'inUse' | 'now' | 'rows' | 'up'>, WriteTools {
  asks: Asks;
  connection: SavedConnection;
  listing: Listing;
  live: LiveRuns;
  conversations: () => Conversations;
  failed: (session: string, why: Say) => void;
  moved: () => void;
  emit: (event: SourceEvent) => void;
}

const PLAIN: SendTools = { prepare: async (images) => [...images], wordless: () => '' };
const nothing = () => undefined;
const SILENT: SendReport = {
  approvalResolved: nothing,
  chatModelSelected: nothing,
  chatAbortTapped: nothing,
  chatMessageQueued: nothing,
  chatQueueHeld: nothing,
  chatQueuedMessageDelivered: nothing,
  chatQueuedMessageEdited: nothing,
  chatSendTapped: nothing,
  nativeHolderRelease: nothing,
};

/** Everything one connection does to a conversation, and what it has to remember for that. */
export class Writing {
  readonly taken: Taken;
  readonly accepted = new Accepted();
  readonly handlers: Handlers;
  private readonly models: Models;
  private readonly post: Post;
  private readonly runner: QueueRunner;
  private readonly creator: Create;
  private readonly sender: Send;
  private readonly stopper: Stop;
  private end?: () => void;

  constructor(private readonly deps: WritingDeps) {
    const { conversations, live, now, report = SILENT, send: tools = PLAIN } = deps;
    this.taken = new Taken(live, now, () => this.look());
    const messages: SendDeps['messages'] = (session) => conversations().messagesOf(session);
    const shared = { ...deps, messages, report, tools, taken: this.taken, accepted: this.accepted };
    this.post = new Post({
      ...shared,
      posted: (session, letter, posted) => this.runner.posted(session, letter, posted),
      ...(deps.backend === 'claude-code' ? { before: (loan, row) => this.models.apply(loan, row) } : {}),
    });
    this.models = new Models({ ...shared, post: this.post });
    this.runner = new QueueRunner({
      ...shared,
      post: this.post,
      sent: (key, nonce, to) => deps.emit({ t: 'sent', key, nonce, to }),
    });
    const sending = {
      ...shared,
      post: this.post,
      runner: this.runner,
      dropSaved: (session: string, nonce: string) => conversations().drop(session, nonce),
      changed: (session: string) => conversations().wrote(session),
    };
    this.sender = new Send(sending);
    this.creator = new Create({ ...sending, models: this.models, sender: this.sender });
    this.stopper = new Stop({
      ...shared,
      post: this.post,
      runner: this.runner,
      told: (session, history) => conversations().observe(session, { type: 'history_reconciled', sessionKey: session, history }),
    });
    const answer = new Answer({ ...shared, post: this.post });
    const manage = new Manage({ ...shared, post: this.post, runner: this.runner, leave: (session) => conversations().gone(session) });
    this.handlers = {
      ...manage.handlers,
      ...this.models.handlers,
      answer: async (params) => answer.answer(params),
      create: (params) => this.creator.create(params),
      fate: ({ nonces }) => this.sender.fate(nonces),
      forget: async (params) => {
        await this.sender.forget(params);
        return {};
      },
      release: async (params) => {
        this.runner.release(params);
        return {};
      },
      send: (params) => this.sender.send(params),
      stop: (params) => this.stopper.stop(params),
      unqueue: async (params) => this.sender.unqueue(params),
    };
  }

  start(): void {
    this.end ??= this.post.start(() => this.runner.ownerChanged());
  }

  stop(): void {
    this.end?.();
    this.end = undefined;
    this.taken.clear();
    this.accepted.clear();
    this.stopper.clear();
  }

  /** After any change of the connection, its rows, its requests or a queue. */
  look(): void {
    this.sender.look();
    this.creator.look();
    this.runner.look();
  }

  /** Before the live runs take it over. */
  hear(session: string, update: SessionUpdate): void {
    this.taken.observe(session, update);
  }

  /** After that, so that the conversation is free already. */
  finished(session: string, update: Extract<SessionUpdate, { type: 'run_finished' }>): void {
    const replaces = update.unappliedInput?.trim() ? this.accepted.giveBack(session, update.runId) : [];
    this.accepted.endRun(session, update.runId, this.deps.now());
    this.runner.finished(session, update, replaces);
  }

  /** The backend told a conversation: `messages` is all that is known of it now. */
  told(session: string, messages: readonly ChatMessage[], { hasActiveRun }: Pick<SessionHistory, 'hasActiveRun'>, askedAt: number): void {
    this.sender.told(session, messages, askedAt, hasActiveRun);
  }

  isUnconfirmed(session: string): boolean {
    return this.models.isUnconfirmed(session);
  }

  isReceived(nonce: string): boolean {
    return this.sender.isReceived(nonce);
  }
}
