import type { AgentAdapter, ChatMessage, SessionHistory } from '@clawket/agent-protocol';

import { mapAdapterChatMessage } from '../chat/adapterUpdates';
import { HISTORY_PAGE_SIZE } from '../chat/constants';
import { CursorHistoryWindow } from '../chat/cursorHistoryWindow';
import { cachedMessageToUiMessage } from '../chat/historyLineage';
import { preserveOptimisticAssistantMessage, preserveToolTiming, prependOlderCachedMessages } from '../chat/historyMergePolicy';
import { ChatCacheService } from '../services/chat-cache';
import type { UiMessage } from '../types/chat';
import { noncesIn } from './accepted';

/** A page can hold nothing to see. Reading on for something visible ends somewhere. */
const MOST_PAGES = 8;

type History = Pick<AgentAdapter, 'loadSession'>;

export interface CacheScope {
  gatewayConfigId: string;
  agentId: string;
  agentName?: string;
  agentEmoji?: string;
  sessionKey: string;
  sessionLabel?: string;
}

const toUi = (messages: readonly ChatMessage[]): UiMessage[] => messages.flatMap((message) => mapAdapterChatMessage(message) ?? []);

/** A saved row as the backend would tell it. Pictures and files keep the address they have on this phone. */
function fromUi(row: UiMessage): ChatMessage {
  const attachments: NonNullable<ChatMessage['attachments']> = [
    ...(row.imageUris ?? []).map((uri) => ({ type: 'image' as const, mimeType: 'image/*', uri })),
    ...(row.fileAttachments ?? []).map(({ fileName, mimeType, uri }) => (
      { type: 'file' as const, mimeType, ...(fileName ? { name: fileName } : {}), ...(uri ? { uri } : {}) })),
    ...(row.artifactAttachments ?? []),
  ];
  return {
    // As the backend names it, so that a turn is the same one before and after it is read again.
    id: row.role === 'tool' ? row.id : row.historyMessageId ?? row.id,
    role: row.role,
    text: row.text,
    ...(row.turnId ? { turnId: row.turnId } : {}),
    ...(row.startsTurn ? { startsTurn: true } : {}),
    ...(row.timestampMs === undefined ? {} : { timestampMs: row.timestampMs }),
    ...(row.idempotencyKey ? { idempotencyKey: row.idempotencyKey } : {}),
    ...(row.attribution ? { attribution: row.attribution } : {}),
    ...(row.sentLocally ? { sentLocally: true } : {}),
    ...(attachments.length ? { attachments } : {}),
    ...(row.toolName ? {
      tool: {
        name: row.toolName,
        status: row.toolStatus ?? 'unknown',
        summary: row.toolSummary,
        input: row.toolArgs,
        output: row.toolDetail,
        durationMs: row.toolDurationMs,
        startedAtMs: row.toolStartedAt,
        finishedAtMs: row.toolFinishedAt,
      },
    } : {}),
  };
}

/**
 * The messages of one conversation, oldest first: what the backend told, and before that what only this phone
 * still has. Some backends page with a cursor of their own, others only tell the last so many. `cursor` stands
 * for both and for this phone's own pages, and nobody else reads it.
 */
export class Transcript {
  /** What the backend told last. Undefined: nothing yet, so everything here is from this phone. */
  private page?: SessionHistory;
  private window?: CursorHistoryWindow;
  /** How many a backend without a cursor is asked for. */
  private limit = HISTORY_PAGE_SIZE;
  /** It told no more when asked for more. */
  private whole = false;
  private saved: ChatMessage[] = [];
  private savedMore = false;
  /** The saved row to go on before, as the copy names it. */
  private savedFrom?: string;
  /** What the user may have to send again is only in the saved copy. Undefined until that is read. */
  private uncertain?: UiMessage[];
  /** Steps with the time this phone measured, for a backend that tells none. */
  private measured: UiMessage[] = [];
  /** The last words of a run, until the history has them. */
  private last?: UiMessage;
  /** The newest prompt when that run ended. A newer one opens a turn those words are not part of. */
  private asked?: UiMessage;
  private epoch = 0;
  /** Older pages taken over. */
  private pages = 0;

  /** `key` is how the backend names the conversation. */
  constructor(private readonly key: string, private readonly scope: CacheScope) {}

  /** The backend has told it, so it is more than a saved copy. */
  get told(): boolean {
    return this.page !== undefined;
  }

  get messages(): ChatMessage[] {
    return this.ended(this.timed([...this.saved, ...this.fromBackend()]));
  }

  get cursor(): string | undefined {
    if (this.window?.nextCursor) return `page:${this.window.nextCursor}`;
    if (this.window) return undefined;
    if (this.page && !this.whole && this.page.messages.length >= this.limit) return `last:${this.limit + HISTORY_PAGE_SIZE}`;
    return this.savedMore ? `saved:${this.savedFrom}` : undefined;
  }

  /** What was sent from here and may never have arrived, oldest first. */
  get unsure(): UiMessage[] {
    if (!this.uncertain?.length) return [];
    const arrived = noncesIn(this.messages);
    return this.uncertain.filter(({ idempotencyKey }) => !idempotencyKey || !arrived.has(idempotencyKey));
  }

  /** The newest page this phone keeps. */
  async restore(): Promise<void> {
    if (this.uncertain) return;
    const { first, messages, more, uncertain } = await this.readSaved();
    // Someone else was faster, or the conversation was reset.
    if (this.uncertain) return;
    this.uncertain = uncertain;
    if (this.told) return;
    this.saved = messages;
    this.savedFrom = first;
    this.savedMore = more;
  }

  /** Reads the newest page. False when `stale` says so, or when something newer came meanwhile. */
  async read(history: History, stale: () => boolean): Promise<SessionHistory | false> {
    const { epoch } = this;
    const late = () => stale() || epoch !== this.epoch;
    const page = await history.loadSession(this.key, { limit: this.limit });
    if (late()) return false;
    const window = this.windowFor(page);
    await this.readOn(history, window, late, () => window!.snapshot().messages.length > 0);
    if (late()) return false;
    this.accept(page, window);
    return page;
  }

  /** The backend told it by itself. False when a page would have to be read, because it says less than is here. */
  hear(page: SessionHistory): boolean {
    const window = this.windowFor(page);
    if (!window && page.messages.length < Math.min(this.fromBackend().length, this.limit)) return false;
    this.accept(page, window);
    return true;
  }

  /** Older messages. `cursor` is the present one. Without `history` only this phone's own can be read. */
  async older(history: History | undefined, stale: () => boolean): Promise<boolean> {
    const { cursor, epoch, pages: known, window: before } = this;
    // The page may ask twice. Only the first answer is taken over.
    const late = () => stale() || epoch !== this.epoch || known !== this.pages;
    if (!cursor?.startsWith('saved:')) {
      if (!history) return false;
      if (before) {
        const window = before.clone();
        const had = window.snapshot().messages.length;
        await this.readOn(history, window, late, () => window.snapshot().messages.length > had);
        if (late()) return false;
        this.window = window;
        this.pages += 1;
        return true;
      }
      const limit = this.limit + HISTORY_PAGE_SIZE;
      const page = await history.loadSession(this.key, { limit });
      if (late()) return false;
      if (page.messages.length > this.page!.messages.length) {
        this.limit = limit;
        this.accept(page);
        return true;
      }
      this.whole = true;
    }
    const present = this.messages;
    const rows = toUi(present);
    let from = this.savedFrom ?? present[0]?.id;
    let found: ChatMessage[] = [];
    let uncertain: UiMessage[] = [];
    let left = true;
    // The copy may hold the same messages under names of its own, so a page can have nothing older.
    for (let pages = 0; left && !found.length && pages < MOST_PAGES; pages += 1) {
      const { first, messages, more, uncertain: waiting } = await this.readSaved(from);
      if (late()) return false;
      uncertain = [...waiting, ...uncertain];
      const older = prependOlderCachedMessages(rows, toUi(messages));
      const kept = new Set(older.slice(0, older.length - rows.length).map(({ id }) => id));
      found = messages.filter(({ id }) => kept.has(id));
      from = first ?? from;
      left = more;
    }
    this.saved = [...found, ...this.saved];
    this.savedFrom = from;
    this.savedMore = left && found.length > 0;
    const ids = new Set(uncertain.map(({ id }) => id));
    this.uncertain = [...uncertain, ...(this.uncertain ?? []).filter(({ id }) => !ids.has(id))];
    this.pages += 1;
    return true;
  }

  /** A run is over. Its last words and the times of its steps stay until the history tells them. */
  finished(last: UiMessage | undefined, steps: readonly UiMessage[]): void {
    this.last = last;
    this.asked = toUi(this.fromBackend().filter(({ role }) => role === 'user').slice(-1))[0];
    this.measured = [...this.measured, ...steps].slice(-HISTORY_PAGE_SIZE);
  }

  /** The user let go of a message that may never have arrived. */
  async drop(nonce: string): Promise<void> {
    await this.restore();
    this.uncertain = this.uncertain?.filter(({ id, idempotencyKey }) => (idempotencyKey ?? id) !== nonce);
  }

  /** Everything told so far is no longer what the conversation is. */
  forget(): void {
    this.epoch += 1;
    this.page = this.window = this.last = this.asked = undefined;
    this.saved = this.measured = this.uncertain = [];
    this.savedFrom = undefined;
    this.savedMore = this.whole = false;
    this.limit = HISTORY_PAGE_SIZE;
  }

  /** For the next start, and for the old interface, which reads the same copy. Never without what only that has. */
  async save(): Promise<void> {
    await this.restore();
    if (!this.page) return;
    await ChatCacheService.saveMessages({ ...this.scope, sessionId: this.page.sessionId }, [...toUi(this.messages), ...this.unsure]);
  }

  private fromBackend(): readonly ChatMessage[] {
    return this.window?.snapshot().messages ?? this.page?.messages ?? [];
  }

  private accept(page: SessionHistory, window?: CursorHistoryWindow): void {
    this.epoch += 1;
    // Saved rows go before what the backend told, so they are only right for the conversation they were read for.
    // A backend that only tells the last so many leaves a gap behind them once it has more.
    if (!this.told || this.page!.sessionId !== page.sessionId || (!window && page.messages.length >= this.limit)) {
      this.saved = [];
      this.savedFrom = undefined;
      this.savedMore = this.whole = false;
    }
    this.page = page;
    this.window = window;
    const told = [...this.fromBackend()];
    if (this.ended(told) === told) this.last = undefined;
  }

  /** Undefined for a backend without a cursor of its own. */
  private windowFor(page: SessionHistory): CursorHistoryWindow | undefined {
    if (page.key !== this.key) throw new Error('History belongs to another conversation');
    if (page.pagination !== 'cursor' && page.nextCursor === undefined && !this.window) return undefined;
    // A reset may keep the key of a conversation and give it a new history.
    const window = this.page?.sessionId === page.sessionId && this.window ? this.window.clone() : new CursorHistoryWindow();
    window.acceptHead(page);
    return window;
  }

  private async readOn(history: History, window: CursorHistoryWindow | undefined, late: () => boolean, enough: () => boolean): Promise<void> {
    for (let pages = 0; window?.nextCursor && !enough() && pages < MOST_PAGES; pages += 1) {
      const cursor = window.nextCursor;
      const page = await history.loadSession(this.key, { limit: HISTORY_PAGE_SIZE, cursor });
      if (late()) return;
      window.append(page, cursor);
    }
  }

  private async readSaved(beforeMessageId?: string): Promise<{ first?: string; messages: ChatMessage[]; more: boolean; uncertain: UiMessage[] }> {
    const { agentId, gatewayConfigId, sessionKey } = this.scope;
    const { hasMore, messages } = await ChatCacheService.getTimelinePage(gatewayConfigId, agentId, sessionKey, { beforeMessageId, pageSize: HISTORY_PAGE_SIZE });
    const rows = messages.map((message) => cachedMessageToUiMessage(message, sessionKey));
    return {
      first: rows[0]?.id,
      messages: rows.filter(({ sendUncertain }) => !sendUncertain).map(fromUi),
      more: hasMore,
      uncertain: rows.filter(({ sendUncertain }) => sendUncertain),
    };
  }

  /** The rules of the native Thread decide on its rows. What they change is taken over from them. */
  private timed(messages: ChatMessage[]): ChatMessage[] {
    if (!this.measured.length) return messages;
    return messages.map((message) => {
      const row = message.tool && mapAdapterChatMessage(message);
      if (!row) return message;
      const [now] = preserveToolTiming(this.measured, [row], this.page?.toolCallAliases);
      return now === row ? message : {
        ...message,
        tool: { ...message.tool!, durationMs: now!.toolDurationMs, startedAtMs: now!.toolStartedAt, finishedAtMs: now!.toolFinishedAt },
      };
    });
  }

  /** The same array when the last words are in there already. */
  private ended(messages: ChatMessage[]): ChatMessage[] {
    if (!this.last) return messages;
    const origins = messages.flatMap((message) => {
      const row = mapAdapterChatMessage(message);
      return row ? [{ message, row }] : [];
    });
    const merged = preserveOptimisticAssistantMessage([...(this.asked ? [this.asked] : []), this.last], origins.map(({ row }) => row));
    const changed = new Map(origins.flatMap(({ message, row }, index) => (
      merged[index]!.text === row.text ? [] : [[message, { ...message, text: merged[index]!.text }] as const])));
    const added = merged.slice(origins.length).map(fromUi);
    if (!changed.size && !added.length) return messages;
    return [...messages.map((message) => changed.get(message) ?? message), ...added];
  }
}
