import { isImageAttachmentMimeType, unsentSlashCommand, type Capabilities, type ChatMessage } from '@clawket/agent-protocol';
import { innerKey, Refused, splitInner, type Fate, type Img, type Outgoing, type Params, type Route, type Sent } from '@clawket/inbox';

import { extractSlashCommand, summarizeAttachmentFormats } from '../chat/chatControllerUtils';
import { createQueuedMessageId, getMessageQueueStore, removeQueuedMessage } from '../chat/messageQueue';
import { getSendFiles } from '../chat/send-files';
import { closeSend, sendRecord, settleSend, unsureSends } from '../chat/send-ledger';
import { forgetUncertainSend } from '../chat/sendRecovery';
import { noncesIn } from './accepted';
import type { InUse } from './conversation';
import type { Post, PostDeps, Way } from './post';
import { isWaiting, type Letter } from './queue';
import { isUsed, type QueueRunner } from './queue-runner';
import { HANDLED, JUST_FINISHED, refuse, UNCERTAIN, UNSUPPORTED, whyNoRoute } from './refusals';
import type { SendReport } from './report';
import type { Row } from './rows';

const NONCE = /^[A-Za-z0-9_-]{16,64}$/;
const MOST_FATES = 50;
/** The computer tells that the app let go right after it has. */
const LET_GO_LIMIT_MS = 10_000;

export const nonceOf = (nonce: unknown): string => (
  typeof nonce === 'string' && NONCE.test(nonce) ? nonce : refuse(UNSUPPORTED));

export interface SendDeps extends Omit<PostDeps, 'posted'> {
  post: Post;
  runner: QueueRunner;
  capabilities: () => Capabilities;
  inUse: () => InUse | null;
  /** Removes a message that may not have arrived from the saved copy of its conversation. */
  dropSaved: (session: string, nonce: string) => Promise<void>;
  /** What the conversation shows besides its history has changed. */
  changed: (session: string) => void;
  report: SendReport;
}

type Ways = Pick<Params<'send'>, 'agree' | 'as'>;

/** Files the page can only name by a handle are read by the shell (see the module table in `inbox-source.md`). */
function imagesOf(files: readonly Outgoing[]): Letter['images'] {
  return files.map((file) => (
    'data' in file ? { uri: '', base64: file.data, mimeType: file.mime, fileName: file.name } : refuse(UNSUPPORTED)));
}

/** The commands about messages of the user: send one, take one back, let one go. */
export class Send {
  private readonly running = new Map<string, Promise<Sent>>();
  /** Conversations whose app was asked to quit. */
  private readonly quitting = new Set<string>();
  /** The computer has these. Whether the Agent got them nobody knows. */
  private readonly received = new Set<string>();
  private readonly waiting = new Set<() => void>();

  constructor(private readonly deps: SendDeps) {}

  /** A repeat of a nonce never sends anything: it gets what is known of the first one. */
  async send(params: Params<'send'>): Promise<Sent> {
    const nonce = nonceOf(params.nonce);
    const running = this.running.get(nonce);
    if (running) return running;
    const known = this.known(nonce);
    if (known) return known;
    const sent = this.start(params, nonce);
    this.running.set(nonce, sent);
    try {
      return await sent;
    } finally {
      this.running.delete(nonce);
    }
  }

  isReceived = (nonce: string): boolean => this.received.has(nonce);

  /** A change may have ended what a send waits for. */
  look(): void {
    for (const wake of [...this.waiting]) wake();
  }

  /** Takes a message back into the composer. */
  unqueue({ key, nonce }: Params<'unqueue'>): { text: string; files?: Img[] } {
    const { backend, connectionId, post, report } = this.deps;
    const row = post.row(key);
    const scope = post.scopeKey(row.session);
    const { items, sendingId } = getMessageQueueStore().read(scope);
    const item = items.find((candidate) => (candidate.nonce ?? candidate.id) === nonce) ?? refuse(HANDLED);
    if (item.id === sendingId || isUsed(connectionId, item)) return refuse(UNCERTAIN);
    // The page cannot be given its files yet, and they must not get lost on the way.
    if (item.images.length) return refuse(UNSUPPORTED);
    closeSend(scope, nonce);
    getMessageQueueStore().update(scope, (state) => removeQueuedMessage(state, item.id));
    report.chatQueuedMessageEdited({ backend });
    return { text: item.text };
  }

  /** Always succeeds: whatever is known of it here goes, and it never leaves this phone from now on. */
  async forget({ key, nonce }: Params<'forget'>): Promise<void> {
    const { connectionId, post } = this.deps;
    const session = this.waitsIn(nonce)
      ?? sendRecord(connectionId, nonce)?.session
      ?? (key === undefined ? undefined : splitInner(key)?.session) ?? '';
    const scope = post.scopeKey(session);
    forgetUncertainSend(scope, nonce);
    getMessageQueueStore().update(scope, (state) => {
      const item = state.items.find((candidate) => (candidate.nonce ?? candidate.id) === nonce);
      return item ? removeQueuedMessage(state, item.id) : state;
    });
    this.received.delete(nonce);
    await this.deps.dropSaved(session, nonce).catch(() => undefined);
    this.deps.changed(session);
  }

  /** What became of the messages a page lost sight of. */
  async fate(nonces: readonly string[]): Promise<Record<string, Fate>> {
    const asked = nonces.slice(0, MOST_FATES);
    await this.ask(asked);
    return Object.fromEntries(asked.map((nonce) => [nonce, this.fateOf(nonce)]));
  }

  /** The backend told the history it was asked for at `askedAt`. */
  told(session: string, messages: readonly ChatMessage[], askedAt: number, active: boolean): void {
    const { accepted, post, runner, taken } = this.deps;
    const scope = post.scopeKey(session);
    const arrived = noncesIn(messages);
    for (const { nonce } of unsureSends(scope)) {
      if (!nonce || !arrived.has(nonce)) continue;
      settleSend(scope, nonce, 'sent');
      runner.settled(session, nonce, 'sent');
    }
    if (active) return;
    taken.idle(session, askedAt);
    for (const letter of accepted.idle(session, messages, askedAt)) {
      settleSend(scope, letter.nonce, 'unsure', letter);
      runner.settled(session, letter.nonce, 'unsure');
    }
  }

  private async start(params: Params<'send'>, nonce: string): Promise<Sent> {
    const { backend, capabilities, post, rows } = this.deps;
    const letter = this.read(params, nonce);
    const row = post.row(params.key);
    if (unsentSlashCommand(letter.text, backend, capabilities())) return refuse(UNSUPPORTED);
    this.tapped(letter);
    const { route } = rows.standing(row);
    if (route.how === 'handover' && params.agree === 'quit') await this.quit(row, route.app);
    const met = rows.runOf(row);
    const way = (now: Route, current: Row) => {
      const how = this.wayOf(now, params, letter, current.session);
      // Guidance is for the run the user saw, not for the one after it.
      return how === 'steer' && rows.runOf(current) !== met ? refuse(JUST_FINISHED) : how;
    };
    if (!way(rows.standing(post.row(row.key)).route, row)) return this.wait(row, letter);
    const posted = await post.hand(row.key, letter, { errand: 'command', way });
    if (!posted) return this.wait(row, letter);
    this.deps.changed(row.session);
    // The user let go of it while it was on its way.
    if (this.isClosed(nonce)) return refuse(HANDLED);
    return { to: 'refused' in posted ? 'waiting' : posted.to };
  }

  private read({ files = [], skill, text }: Params<'send'>, nonce: string): Letter {
    const words = typeof text === 'string' ? text.trim() : '';
    if (!words && !files.length) return refuse({ say: 'error.empty' });
    const createdAt = this.deps.now();
    return { id: createQueuedMessageId(createdAt), nonce, text: words, images: imagesOf(files), createdAt, ...(skill ? { skill } : {}) };
  }

  /** Undefined: it waits. The last word is the route of the moment it goes out. */
  private wayOf(route: Route, { agree, as }: Ways, { id, images }: Letter, session: string): Way | undefined {
    switch (route.how) {
      case 'no':
        return refuse(whyNoRoute(route));
      case 'handover':
        // Agreed to and done, and the computer has not said yet that it is free.
        return refuse(agree === 'quit' ? { say: 'error.heldBy', with: { app: route.app } } : whyNoRoute(route));
      case 'official':
        if (images.length) return refuse(typeof route.textOnly === 'object' ? route.textOnly : UNSUPPORTED);
        return 'official';
      case 'steer':
        return as === 'steer' && !images.length ? 'steer' : undefined;
      case 'wait':
        return undefined;
      default: {
        if (as === 'steer') return refuse(JUST_FINISHED);
        const queue = getMessageQueueStore().read(this.deps.post.scopeKey(session));
        // It overtakes none that waits. One that is held stays held.
        return queue.items.some((item) => item.id !== id && isWaiting(queue, item)) ? undefined : 'send';
      }
    }
  }

  private wait({ session }: Row, letter: Letter): Sent {
    if (this.isClosed(letter.nonce)) return refuse(HANDLED);
    this.deps.runner.add(session, letter);
    return { to: 'waiting' };
  }

  private isClosed(nonce: string): boolean {
    return sendRecord(this.deps.connectionId, nonce)?.state === 'closed';
  }

  /** Asks the app to quit, as the user has just agreed to in words that name it. Nothing is sent before it is gone. */
  private async quit({ key, session }: Row, app: Extract<Route, { how: 'handover' }>['app']): Promise<void> {
    const { backend, broker, connectionId, post, report, rows } = this.deps;
    if (this.quitting.has(session)) return refuse({ say: 'error.sendingPrevious' });
    this.quitting.add(session);
    const isHeld = () => rows.standing(post.row(key)).route.how === 'handover';
    try {
      const answer = await broker.withActive(connectionId, async (loan) => {
        // It may have quit by itself, or begun a task that must not be cut off.
        if (!isHeld()) return undefined;
        const { adapter } = loan;
        if (!adapter.releaseSessionHolder) return refuse(UNSUPPORTED);
        const released = adapter.releaseSessionHolder(rows.scopeOf(post.row(key)).key);
        loan.written();
        return released.catch(() => ({ released: false as const, reason: 'failed' as const }));
      }, { errand: 'command' });
      if (!answer) return;
      report.nativeHolderRelease({ backend, result: answer.released ? 'released' : answer.reason });
      if (!answer.released) return refuse({ say: answer.reason === 'busy' ? 'error.appBusy' : 'error.appStayed', with: { app } });
      await this.until(() => !isHeld(), LET_GO_LIMIT_MS);
    } finally {
      this.quitting.delete(session);
    }
  }

  private until(isDone: () => boolean, limit: number): Promise<void> {
    if (isDone()) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const end = () => {
        clearTimeout(timer);
        this.waiting.delete(wake);
      };
      const wake = () => {
        try {
          if (!isDone()) return;
          end();
          resolve();
        } catch (error) {
          end();
          reject(error);
        }
      };
      const timer = setTimeout(() => {
        end();
        resolve();
      }, limit);
      this.waiting.add(wake);
    });
  }

  /** What is known of a nonce that was used before. */
  private known(nonce: string): Promise<Sent> | undefined {
    if (this.waitsIn(nonce) !== undefined) return Promise.resolve({ to: 'waiting' });
    const { state, to } = this.fateOf(nonce);
    switch (state) {
      case 'unknown':
        return undefined;
      case 'closed':
        return Promise.reject(new Refused(HANDLED));
      default:
        if (to && to !== 'unsure') return Promise.resolve({ to });
        return this.ask([nonce]).then(() => ({ to: 'unsure', ...(this.isReceived(nonce) ? { received: true as const } : {}) }));
    }
  }

  private fateOf(nonce: string): Fate {
    const { backend, connectionId } = this.deps;
    const record = sendRecord(connectionId, nonce);
    if (record) {
      const { session, state, to } = record;
      // One that was let go of may have been for no conversation this phone knows.
      return { state, ...(session ? { key: innerKey(backend, session) } : {}), ...(to ? { to } : {}) };
    }
    const session = this.waitsIn(nonce);
    if (session !== undefined) return { state: 'queued', key: innerKey(backend, session) };
    return { state: this.running.has(nonce) ? 'started' : 'unknown' };
  }

  private waitsIn(nonce: string): string | undefined {
    return [...getSendFiles().of(this.deps.connectionId).queues]
      .find(([, items]) => items.some((item) => (item.nonce ?? item.id) === nonce))?.[0];
  }

  /**
   * Whether the computer has what may not have arrived. Its receipt is no proof that the Agent got the message,
   * so this settles nothing: only a row of the history does. Asks nothing where the connection is not in use.
   */
  private async ask(nonces: readonly string[]): Promise<void> {
    const { connectionId, inUse, rows } = this.deps;
    await Promise.all(nonces.map(async (nonce) => {
      const record = sendRecord(connectionId, nonce);
      const adapter = inUse()?.adapter;
      if (record?.to !== 'unsure' || !adapter?.capabilities.promptStatus || !adapter.getPromptStatus || this.received.has(nonce)) return;
      const row = rows.of(record.session);
      const status = await adapter.getPromptStatus(row ? rows.scopeOf(row).key : record.session, nonce).catch(() => undefined);
      if (status?.status !== 'recorded') return;
      this.received.add(nonce);
      this.deps.changed(record.session);
    }));
  }

  private tapped({ images, text }: Letter): void {
    const { backend, report } = this.deps;
    const pictures = images.filter(({ mimeType }) => isImageAttachmentMimeType(mimeType)).length;
    report.chatSendTapped({
      backend,
      has_text: text.length > 0,
      text_length: text.length,
      attachment_count: images.length,
      image_count: pictures,
      file_count: images.length - pictures,
      attachment_formats: summarizeAttachmentFormats([...images]) ?? undefined,
      is_command: text.startsWith('/'),
      slash_command: extractSlashCommand(text) ?? undefined,
      session_key_present: true,
    });
  }
}
