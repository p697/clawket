import { quoteBlock, type MessageQuote } from '../../mobile/src/chat/messageQuote';
import { MAX_MESSAGE_CHARS, type Receipt, type HistoryMessage, type Thread } from './model';
import type { Echo } from './transcript';
import { draftCopy } from '../../mobile/src/chat/draft-copy';
import { t } from './copy';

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
  nonce?: string;
  queue?: boolean;
  echo?: Echo & { composition?: Composition };
  previous?: Echo[];
  queuedText?: string;
};
export function changedSource(draft: Draft, epoch: number, transcript?: string) {
  return (
    !!(draft.text || draft.image || draft.quote || draft.echo) &&
    draft.epoch !== undefined &&
    ((draft.epoch !== epoch && (!transcript || draft.source !== transcript)) ||
      (!!draft.source && !!transcript && draft.source !== transcript))
  );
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
export function scopedDraft(d: Draft, mode: Thread['mode'], epoch = 0, transcript?: string): Draft {
  if (
    d.receipt !== 'queued' ||
    (mode === 'queue' && (d.epoch ?? 0) === epoch && (!d.source || !transcript || d.source === transcript))
  )
    return d;
  return { ...currentDraft(d), previous: d.previous };
}

export function draftLines(d: Draft | undefined) {
  const lines: { label: string; text: string }[] = [];
  if (!d) return lines;
  if (d.echo && (d.pending || unresolved(d)))
    lines.push({
      label: d.pending ? '发送中' : d.receipt === 'unknown' ? '发送待确认' : '未发送',
      text: d.echo.text,
    });
  if (d.text.trim() || d.image || d.quote)
    lines.push({
      label: d.receipt === 'rejected' && !d.echo ? '未发送' : draftLabel,
      text: outgoingText(d) || '[图片]',
    });
  if (d.receipt === 'queued' && d.queuedText) lines.push({ label: '已入队', text: d.queuedText });
  return lines;
}

export const blank: Draft = { text: '' };
export const unresolved = (d: Draft) => d.receipt === 'unknown' || (d.receipt === 'rejected' && !!d.echo);
// Only a still-unresolved turn needs feedback here. A real receipt changes
// the draft itself, and a check that outlived its chat has nothing to report.
export type DeliveryReview = 'missing' | 'unavailable' | undefined;

// The submitted turn and the next draft have independent lifetimes. A
// delayed HTTP response may update its own turn only, even after navigation.
export class Drafts extends Map<string, Draft> {
  private listeners = new Set<() => void>();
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
  begin(key: string, queue: boolean, after?: string, transcript?: string) {
    const before = this.get(key);
    if (!before || before.pending || unresolved(before)) return;
    const text = outgoingText(before);
    if (!text || text.length > MAX_MESSAGE_CHARS) return;
    const nonce = crypto.randomUUID();
    const sentAt = Date.now();
    const echo = {
      nonce,
      after,
      transcript,
      text,
      image: before.image,
      sentAt,
      ...(before.quote && { composition: { text: before.text, quote: before.quote } }),
    };
    const previous = [...(before.previous || []), ...(!before.queue && before.echo ? [before.echo] : [])]
      .filter((old) => old.transcript === transcript && sentAt - (old.sentAt ?? 0) < 90000)
      .slice(-4);
    this.set(key, {
      text: '',
      epoch: before.epoch,
      source: transcript,
      nonce,
      queue,
      pending: true,
      echo,
      previous: previous.length ? previous : undefined,
    });
    return echo;
  }
  settle(key: string, nonce: string, status: Receipt['status']) {
    const current = this.get(key);
    if (!current || current.nonce !== nonce || !current.echo) return;
    const next = { ...current, pending: false, receipt: status };
    if (status === 'rejected' && !current.text && !current.image && !current.quote) {
      Object.assign(next, current.echo.composition ?? { text: current.echo.text });
      next.image = current.echo.image;
      next.echo = undefined;
    }
    if (status === 'queued') {
      next.queuedText = current.echo.text.slice(0, 180);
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
