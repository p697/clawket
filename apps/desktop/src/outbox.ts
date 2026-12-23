import { quoteBlock, type MessageQuote } from '../../mobile/src/chat/messageQuote';
import { MAX_MESSAGE_CHARS, type Receipt, type HistoryMessage, type Thread } from './model';
import type { Echo } from './transcript';
import { draftCopy } from '../../mobile/src/chat/draft-copy';
import { sameQueueOwner } from '../../mobile/src/chat/queue-owner';
import { t, unconfirmedSendLabel } from './copy';
import type { SendRefusal } from '@clawket/agent-protocol';

const draftLabel = draftCopy(t).label;

type Composition = {
  text: string;
  quote?: MessageQuote;
};
export type Draft = Composition & {
  epoch?: number;
  source?: string;
  image?: Echo['image'];
  pending?: boolean;
  receipt?: Receipt['status'];
  // Why this receipt is a rejection, when the Bridge named a reason.
  refusal?: SendRefusal;
  nonce?: string;
  queue?: boolean;
  echo?: Echo & { composition?: Composition };
  previous?: Echo[];
  queuedText?: string;
};
// Undefined means history is unavailable (inbox, offline, still loading).
// Null means a successful read no longer identifies this conversation.
type Source = string | null | undefined;
export function changedSource(draft: Draft, epoch: number, transcript?: Source) {
  // Matching history can recover a draft, but it cannot move an unsettled
  // queue submission to a new instance while the next message is being typed.
  if (draft.queue && draft.echo && draft.epoch !== undefined)
    return !sameQueueOwner({ epoch: draft.epoch, source: draft.source }, { epoch, source: transcript });
  return (
    !!(draft.text || draft.image || draft.quote || draft.echo) &&
    draft.epoch !== undefined &&
    ((draft.epoch !== epoch && (!transcript || draft.source !== transcript)) ||
      (!!draft.source && transcript !== undefined && draft.source !== transcript))
  );
}
export type DraftEdit = Partial<Pick<Draft, 'text' | 'image' | 'quote' | 'receipt'>>;
export function editDraft(
  draft: Draft,
  patch: DraftEdit,
  epoch: number,
  transcript: Source,
): Draft {
  // Typing during a failed read cannot erase a previously known source.
  if ((transcript === undefined && draft.epoch !== undefined) || changedSource(draft, epoch, transcript))
    return { ...draft, ...patch };
  return { ...draft, epoch, source: transcript ?? undefined, ...patch };
}
export function outgoingText({ text, quote }: Composition) {
  return ((quote ? quoteBlock(quote) : '') + text).trim();
}

// Retain the next composition independently of the submitted turn.
function currentDraft({ text, quote, image, epoch, source }: Draft): Draft {
  return { text, quote, image, epoch, source };
}

// A queue receipt records admission by one instance, not the next use of the
// same address. Never rebind it while editing or confirming a later draft.
export function scopedDraft(
  d: Draft,
  mode: Thread['mode'],
  epoch = 0,
  transcript?: Source,
): Draft {
  // Only history can retire a delivered echo on a replaced conversation.
  // The catalog alone doesn't tell us whether the same transcript resumed.
  if (
    transcript !== undefined &&
    d.echo &&
    !d.pending &&
    !unresolved(d) &&
    changedSource(d, epoch, transcript)
  )
    return currentDraft(d);
  if (
    d.receipt !== 'queued' ||
    (mode === 'queue' && sameQueueOwner({ epoch: d.epoch ?? 0, source: d.source }, { epoch, source: transcript }))
  )
    return d;
  return { ...currentDraft(d), previous: d.previous };
}

const hasContent = (d: Draft) => !!(d.text.trim() || d.image || d.quote);

export function draftLines(d: Draft | undefined) {
  const lines: { label: string; text: string }[] = [];
  if (!d) return lines;
  if (d.echo && (d.pending || unresolved(d)))
    lines.push({
      label: d.pending ? '发送中' : d.receipt === 'unknown' ? unconfirmedSendLabel : t('Not sent'),
      text: d.echo.text,
    });
  if (hasContent(d))
    lines.push({
      label: d.receipt === 'rejected' && !d.echo ? t('Not sent') : draftLabel,
      text: outgoingText(d) || '[图片]',
    });
  if (d.receipt === 'queued' && d.queuedText) lines.push({ label: '已入队', text: d.queuedText });
  return lines;
}

export const blank: Draft = { text: '' };
export const unresolved = (d: Draft) => d.receipt === 'unknown' || (d.receipt === 'rejected' && !!d.echo);
export type ExitRisk = 'draft' | 'pending' | 'both' | undefined;
// Only a still-unresolved turn needs feedback here. A real receipt changes
// the draft itself, and a check that outlived its chat has nothing to report.
export type DeliveryReview = 'missing' | 'unavailable' | undefined;

// The submitted turn and the next draft have independent lifetimes. A
// delayed HTTP response may update its own turn only, even after navigation.
export class Drafts extends Map<string, Draft> {
  private listeners = new Set<() => void>();
  // Only a flag leaves a guest's own workspace. Accepted and queued echoes
  // have already been handed off, independently of a new composition.
  exitRisk = (): ExitRisk => {
    let draft = false;
    let pending = false;
    for (const item of this.values()) {
      draft ||= hasContent(item) || (item.receipt === 'rejected' && !!item.echo);
      pending ||= !!item.pending || item.receipt === 'unknown';
    }
    return draft ? (pending ? 'both' : 'draft') : pending ? 'pending' : undefined;
  };
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };
  set(key: string, value: Draft) {
    super.set(key, value);
    for (const fn of this.listeners) fn();
    return this;
  }
  resolveSource(key: string, expected: Draft, epoch: number, transcript: string | null, choice: 'use' | 'clear') {
    if (
      this.get(key) !== expected ||
      expected.pending ||
      unresolved(expected) ||
      !changedSource(expected, epoch, transcript)
    )
      return;
    // A person can carry their composition, never a previous request or its receipt.
    this.set(key, choice === 'use' ? { ...currentDraft(expected), epoch, source: transcript ?? undefined } : blank);
  }
  begin(key: string, queue: boolean, after?: string, transcript?: Source, epoch?: number) {
    const before = this.get(key);
    if (!before || before.pending || unresolved(before)) return;
    if (changedSource(before, epoch ?? before.epoch ?? 0, transcript)) return;
    const text = outgoingText(before);
    if (!text || text.length > MAX_MESSAGE_CHARS) return;
    const nonce = crypto.randomUUID();
    const sentAt = Date.now();
    const echo = {
      nonce,
      after,
      transcript: transcript ?? undefined,
      text,
      image: before.image,
      sentAt,
      ...(before.quote && { composition: { text: before.text, quote: before.quote } }),
    };
    const previous = [...(before.previous || []), ...(!before.queue && before.echo ? [before.echo] : [])]
      .filter((old) => old.transcript === echo.transcript && sentAt - (old.sentAt ?? 0) < 90000)
      .slice(-4);
    this.set(key, {
      text: '',
      epoch: epoch ?? before.epoch,
      source: echo.transcript,
      nonce,
      queue,
      pending: true,
      echo,
      previous: previous.length ? previous : undefined,
    });
    return echo;
  }
  settle(key: string, nonce: string, status: Receipt['status'], refusal?: SendRefusal) {
    const current = this.get(key);
    if (!current || current.nonce !== nonce || !current.echo) return;
    const next: Draft = { ...current, pending: false, receipt: status };
    if (status === 'rejected' && refusal) next.refusal = refusal;
    if (status === 'rejected' && !current.text && !current.image && !current.quote) {
      Object.assign(next, current.echo.composition ?? { text: current.echo.text });
      next.image = current.echo.image;
      next.echo = undefined;
    }
    if (status === 'queued') {
      // The receipt is the only way to review this turn until Codex runs it.
      // Keep the bounded original here and shorten only the visible summary.
      next.queuedText = current.echo.text;
      next.echo = undefined;
    }
    this.set(key, next);
  }
  // An absent or unreadable receipt is never a rejection. A current history
  // read may still resolve the original request while its receipt is in flight.
  async review(
    key: string,
    nonce: string,
    reads: {
      current: () => boolean;
      history: () => Promise<boolean>;
      receipt?: () => Promise<Receipt>;
    },
  ): Promise<DeliveryReview> {
    const active = () => {
      const d = this.get(key);
      return (
        reads.current() &&
        d?.nonce === nonce &&
        !d.pending &&
        d.receipt === 'unknown' &&
        d.echo?.nonce === nonce
      );
    };
    if (!active()) return;
    let status: Receipt['status'] | undefined;
    if (reads.receipt) {
      try {
        status = (await reads.receipt()).status;
      } catch {
        // History may already include the user message despite this error.
      }
      if (!active()) return;
      if (status === 'rejected' || status === (this.get(key)?.queue ? 'queued' : 'accepted')) {
        this.settle(key, nonce, status);
        return;
      }
    }
    const ok = await reads.history().catch(() => false);
    if (!active()) return;
    return ok && (!reads.receipt || status === 'unknown') ? 'missing' : 'unavailable';
  }
  reconcile(key: string, messages: HistoryMessage[]) {
    const draft = this.get(key);
    if (!draft?.previous && !draft?.nonce) return;
    const actual = new Map(
      messages
        .filter(
          (m) =>
            m.role === 'user' && !m.sentLocally && m.idempotencyKey && m.id !== 'local-' + m.idempotencyKey,
        )
        .map((m) => [m.idempotencyKey, m]),
    );
    const confirmed = !!draft.nonce && actual.has(draft.nonce);
    const previous = draft.previous?.filter((item) => !actual.has(item.nonce));
    if (!confirmed && previous?.length === draft.previous?.length) return;
    const next: Draft = confirmed ? currentDraft(draft) : { ...draft };
    if (previous?.length) next.previous = previous;
    else delete next.previous;
    if (next.echo) {
      for (const old of draft.previous ?? []) {
        const row = actual.get(old.nonce);
        if (row && old.after === draft.echo?.after) next.echo = { ...next.echo, after: row.id };
      }
    }
    this.set(key, next);
    if (confirmed) return draft.nonce;
  }
  dismiss(key: string, nonce: string) {
    const d = this.get(key);
    if (!d || d.nonce !== nonce || d.echo?.nonce !== nonce || d.pending || !unresolved(d)) return;
    this.set(key, { ...currentDraft(d), previous: d.previous });
  }
  restore(key: string) {
    const draft = this.get(key);
    if (
      !draft?.echo ||
      draft.receipt !== 'rejected' ||
      draft.pending ||
      draft.text ||
      draft.image ||
      draft.quote
    )
      return;
    this.set(key, {
      ...(draft.echo.composition ?? { text: draft.echo.text }),
      image: draft.echo.image,
      previous: draft.previous,
      epoch: draft.epoch,
      source: draft.source,
    });
  }
}
