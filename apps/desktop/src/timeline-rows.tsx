import { memo, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  ArrowUpLeft,
  Check,
  Clock3,
  Ellipsis,
  CloudOff,
  RotateCcw,
  Forward,
  FileText,
  ImageIcon,
  Maximize2,
  Copy,
  Reply,
} from 'lucide-react';
import type { ChatMessage } from '@clawket/agent-protocol';
import type { FilePart } from './deliverables';
import type { History, HistoryMessage } from './model';
import { Prose } from './elements';
import { shortTime, shortDay } from './inbox';
import { PacedBubble, type StreamSeed } from './stream';
import { startsWithHeading } from '../../mobile/src/chat/streamMarkdown';
import { THREAD_TIME_GAP_MS, formatThreadTimestamp } from '@clawket/inbox';
import { QUOTE_PREVIEW_LINES, quotedMessage, quoteSearchTerms } from '../../mobile/src/chat/messageQuote';
import { t, unconfirmedSendLabel } from './copy';
import { timeLineBefore, type TimeCursor } from './rhythm';
import type { Turn } from './work';
import { WorkReceipt } from './work-record';

/** Where turns fold into the timeline: hidden rows, receipts and system events, by row index. */
export type WorkLayout = {
  folded: Set<number>;
  after: Map<number, Turn>;
  events: Map<number, { label: string; turn: Turn }>;
  open?: string;
  earlier: boolean;
};

// Keep the outline threshold independent of how the first line is laid out.
export const readingClass = (text: string) =>
  text.length >= 560 ? 'reply long' : startsWithHeading(text) ? 'reply structured' : 'reply';

export function Thumbnail({
  item,
  open,
  artifactIssue,
}: {
  item: FilePart;
  open: () => void;
  artifactIssue?: string;
}) {
  const src = imageSource(item);
  const notice = item.content ? undefined : item.artifactId ? artifactIssue : '暂不能预览';
  const [size, setSize] = useState('');
  return (
    <button
      className={src ? 'file photo' : 'file'}
      title={item.name}
      onClick={open}
      disabled={!!notice}
    >
      {src && (
        <img
          loading="lazy"
          src={src}
          alt=""
          onLoad={({ currentTarget: image }) => setSize(image.naturalWidth + ' × ' + image.naturalHeight)}
        />
      )}
      <span>
        {src ? <ImageIcon aria-hidden="true" /> : <FileText aria-hidden="true" />}
        <bdi>{item.name || (src ? '图片' : '附件')}</bdi>
        {src && (
          <>
            <small>{size}</small>
            <Maximize2 aria-label="放大查看" />
          </>
        )}
      </span>
      {notice && <small className="fileHint">{notice}</small>}
    </button>
  );
}
// Leave the sender's own six lines available even after quoting a long reply.
function OwnText({ text, actions }: { text: string; actions: RefObject<RowActions> }) {
  const quote = useMemo(() => quotedMessage(text), [text]);
  const referenceId = useId();
  const lookup = useRef<HTMLButtonElement>(null);
  const reference = useRef<HTMLSpanElement>(null);
  const body = useRef<HTMLSpanElement>(null);
  const [folded, fold] = useState(true);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !folded) return;
    const cited = reference.current;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1 ||
      !!cited && cited.scrollHeight > cited.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    if (cited) watch.observe(cited);
    return () => watch.disconnect();
  }, [text, folded]);
  return (
    <>
      {quote && (
        <blockquote
          className={quote.source ? 'sentQuote' : 'sentQuote searchable'}
          dir="auto"
          onClick={(e) => {
            const button = lookup.current;
            if (!button || (!button.contains(e.target as Node) && window.getSelection()?.toString())) return;
            e.stopPropagation();
            const terms = quoteSearchTerms(quote);
            if (terms.length) actions.current.findQuote(button, terms);
          }}
        >
          {quote.source ? <p>{quote.source}</p> : (
            <button
              type="button"
              className="quoteLookup"
              key={quote.reference}
              ref={lookup}
              aria-label={t('Find quote in earlier messages')}
              aria-describedby={referenceId}
              title={t('Find quote in earlier messages')}
            >
              <ArrowUpLeft aria-hidden="true" />
            </button>
          )}
          <span id={referenceId} ref={reference} className={folded ? 'said folded' : 'said'}
            style={folded ? { WebkitLineClamp: QUOTE_PREVIEW_LINES } : undefined}>
            {quote.reference}
          </span>
        </blockquote>
      )}
      <span ref={body} className={folded ? 'said folded' : 'said'} dir="auto">
        {quote?.note ?? text}
      </span>
      {long && (
        <button
          className="unfold"
          aria-expanded={!folded}
          onClick={(e) => {
            e.stopPropagation();
            fold(!folded);
          }}
        >
          {folded ? '展开全文' : '收起全文'}
        </button>
      )}
    </>
  );
}
export const imageSource = (i: FilePart) =>
  i.content && /^image\/(png|jpeg|webp|gif)$/.test(i.mimeType)
    ? 'data:' + i.mimeType + ';base64,' + i.content
    : undefined;
// Prefer the last line. A floating strip below a wide reply must never
// intercept a click intended for its work receipt.
function placeActions(row: HTMLElement) {
  const menu = row.querySelector<HTMLElement>('.tools');
  const viewport = row.closest('.timeline')?.getBoundingClientRect();
  if (!menu || !viewport) return;
  // Long-form replies already reserve a line below the text.
  menu.classList.remove('stacked', 'beside');
  if (getComputedStyle(menu).position === 'static') return;
  const bounds = row.getBoundingClientRect();
  const bubble = (row.querySelector('.bubble') ?? row).getBoundingClientRect();
  const mine = row.classList.contains('mine');
  const beside = (mine ? bubble.left - viewport.left : viewport.right - bubble.right) > menu.offsetWidth + 16;
  menu.classList.toggle('beside', beside);
  let height = menu.offsetHeight;
  let desired = beside ? bubble.bottom - height : bubble.bottom + 4;
  if (!beside) {
    const next = row.nextElementSibling;
    const receipt = next?.matches('.workReceipt') ? next.getBoundingClientRect() : undefined;
    const above = receipt || desired + height > viewport.bottom - 6;
    // On a narrow pane the strip above a reply can cover the opening
    // characters of the question. Stack the time in the available gutter.
    const neighbor = above ? row.previousElementSibling : next;
    if (neighbor?.matches('article') && neighbor.classList.contains('mine') !== mine && menu.querySelector('time')) {
      const other = neighbor.getBoundingClientRect();
      const space = (mine ? bounds.right - other.right : other.left - bounds.left) - 4;
      if (space < menu.offsetWidth) {
        menu.classList.add('stacked');
        if (menu.offsetWidth > space) menu.classList.remove('stacked');
        else height = menu.offsetHeight;
      }
    }
    if (above) desired = bubble.top - height - 4;
    // A nearly scrolled-out bubble may have no room above it, even
    // after clipping to the viewport. In that case skip the whole receipt.
    if (receipt && Math.max(desired, viewport.top + 6) + height > receipt.top)
      desired = receipt.bottom + 4;
  }
  const top = Math.max(viewport.top + 6, Math.min(desired, viewport.bottom - height - 6));
  menu.style.top = top - bounds.top + 'px';
}

// Observe just the rows in use, even in a long conversation. A reply can
// grow while the pointer is still, or be resized by a panel in the sidebar.
export function watchMessageActions(area: HTMLElement) {
  let active: HTMLElement | undefined;
  let pointed: HTMLElement | undefined;
  let focused: HTMLElement | undefined;
  let watched = new Set<HTMLElement>();
  function place() {
    for (const row of watched) if (area.contains(row)) placeActions(row);
  }
  const resize = new ResizeObserver(place);
  function track() {
    resize.disconnect();
    watched = new Set([active, pointed, focused].filter((row): row is HTMLElement => !!row));
    if (watched.size) resize.observe(area);
    for (const row of watched) resize.observe(row);
    place();
  }
  const article = (target: EventTarget | null) =>
    target instanceof Element && area.contains(target) ? target.closest<HTMLElement>('article[data-at]') : null;
  function point(row?: HTMLElement) {
    if (row === pointed) return;
    pointed?.removeAttribute('data-pointed');
    pointed = row;
    pointed?.setAttribute('data-pointed', '');
    track();
  }
  // A new reply can appear under a stationary cursor. CSS :hover alone
  // would open an unpositioned menu over its first line.
  function move(e: PointerEvent) {
    if (e.pointerType !== 'touch') point(article(e.target) ?? undefined);
  }
  function leave(e: PointerEvent) {
    if (pointed && (!(e.relatedTarget instanceof Node) || !pointed.contains(e.relatedTarget))) point();
  }
  function focus(e: FocusEvent) {
    const row = article(e.type === 'focusin' ? e.target : e.relatedTarget) ?? undefined;
    if (focused === row) return;
    focused = row;
    track();
  }
  function update() {
    const selection = window.getSelection();
    const node = selection?.rangeCount && !selection.isCollapsed
      ? selection.getRangeAt(0).commonAncestorContainer
      : undefined;
    const root = node instanceof Element ? node : node?.parentElement;
    const row = root?.closest('article:not(.stream) .bubble')?.closest('article');
    const next = row && area.contains(row) ? row : undefined;
    if (next === active) return;
    active?.removeAttribute('data-selected-text');
    active = next;
    active?.setAttribute('data-selected-text', '');
    track();
  }
  area.addEventListener('pointermove', move);
  area.addEventListener('pointerout', leave);
  area.addEventListener('focusin', focus);
  area.addEventListener('focusout', focus);
  document.addEventListener('selectionchange', update);
  return () => {
    resize.disconnect();
    area.removeEventListener('pointermove', move);
    area.removeEventListener('pointerout', leave);
    area.removeEventListener('focusin', focus);
    area.removeEventListener('focusout', focus);
    document.removeEventListener('selectionchange', update);
    active?.removeAttribute('data-selected-text');
    pointed?.removeAttribute('data-pointed');
  };
}

// The browser clears the selection when a toolbar button takes focus.
// Keep it through mousedown and read only ranges inside this message body.
function preserveSelection(event: React.MouseEvent) {
  if (event.button === 0 && !window.getSelection()?.isCollapsed) event.preventDefault();
}

function selectedText(button: HTMLElement, original: string) {
  const selection = window.getSelection();
  const bubble = button.closest('article')?.querySelector('.bubble');
  if (!selection || !bubble || selection.isCollapsed || !selection.rangeCount) return original;
  const range = selection.getRangeAt(0);
  if (!range.intersectsNode(bubble)) return original;
  if (
    selection.rangeCount !== 1 ||
    !bubble.contains(range.commonAncestorContainer) ||
    [...bubble.querySelectorAll('button,.delivery')].some((control) => range.intersectsNode(control))
  ) return;
  const passage = selection.toString();
  return passage.trim() ? passage : undefined;
}

export type RowActions = {
  retry(): void;
  find(): void;
  findQuote(button: HTMLButtonElement, terms: string[]): void;
  dismiss(): void;
  open(item: FilePart): void;
  forward(text: string): void;
  copy(message: ChatMessage): void;
  reply(text: string): void;
  invalidSelection(): void;
  record(turn: Turn): void;
};
type Props = {
  all: HistoryMessage[];
  /** Drains the saved reply from where the live reply stopped. */
  seed: RefObject<StreamSeed>;
  /** The newest saved reply is still being written. */
  liveTail: boolean;
  /** The newest saved row is only the beginning of the reply that is written below the rows. */
  hideTail?: boolean;
  work: WorkLayout;
  questions?: History['questions'];
  actions: RefObject<RowActions>;
  local: boolean;
  artifactIssue?: string;
  canWrite: boolean;
  canFind: boolean;
  retryId?: string;
  retryDisabled: boolean;
  replyDisabled: boolean;
  sentId: string;
  replyId: string;
  copied: string;
  delivery: 'sending' | 'rejected' | 'unknown' | 'sent';
};
// Typing, resizing the input and scrolling do not need a fresh render of
// hundreds of messages. Read the current draft and action targets on click.
export const TimelineRows = memo(function TimelineRows({
  all,
  seed,
  liveTail,
  hideTail,
  work,
  questions,
  actions,
  local,
  artifactIssue,
  canWrite,
  canFind,
  retryId,
  retryDisabled,
  replyDisabled,
  sentId,
  replyId,
  copied,
  delivery,
}: Props) {
  const lines: ReactNode[] = [];
  const today = new Date(),
    yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  const dateFor = (m: ChatMessage) => {
    if (!m.timestampMs) return '';
    const d = new Date(m.timestampMs);
    if (d.toDateString() === today.toDateString()) return '今天';
    if (d.toDateString() === yesterday.toDateString()) return '昨天';
    return shortDay(d, today);
  };
  const occurrences = new Map<string, number>();
  const rowKey = (id: string) => {
    const n = occurrences.get(id) ?? 0;
    occurrences.set(id, n + 1);
    return JSON.stringify([id, n]);
  };
  const cursor: TimeCursor = { day: '', time: 0 };
  const receiptAfter = (i: number) => {
    const turn = work.after.get(i);
    if (!turn) return;
    lines.push(
      <WorkReceipt
        key={rowKey('work-' + turn.key)}
        turn={turn}
        earlier={work.earlier}
        open={work.open === turn.key}
        toggle={() => actions.current.record(turn)}
      />,
    );
  };
  for (let i = 0; i < all.length; i++) {
    receiptAfter(i - 1);
    const m = all[i];
    // Steps and narration live in the work record; only what was said stays here.
    if (work.folded.has(i) || m.role === 'tool' || (hideTail && i === all.length - 1)) continue;
    const event = work.events.get(i);
    if (event) {
      lines.push(
        <div className="sysEvent" key={rowKey(m.id)}>
          <button onClick={() => actions.current.record(event.turn)} title="查看原文和工作记录">
            <RotateCcw aria-hidden="true" />
            {event.label}
          </button>
        </div>,
      );
      continue;
    }
    const stamp = dateFor(m);
    if (timeLineBefore(cursor, m, stamp)) {
      lines.push(
        <div className="stamp" key={rowKey('date-' + m.id)}>
          <time>{formatThreadTimestamp(m.timestampMs!, 'zh-CN', today.getTime(), '昨天')}</time>
        </div>,
      );
    }
    if (m.boundary) {
      lines.push(
        <div className="boundary" key={m.id}>
          <span>{m.text}</span>
          {m.id === retryId && (
            <button className="link" disabled={retryDisabled} onClick={() => actions.current.retry()}>
              重试加载旧消息
            </button>
          )}
          {canFind && m.boundary === 'reset' && (
            <button className="link" onClick={() => actions.current.find()}>
              查找旧消息
            </button>
          )}
        </div>,
      );
      continue;
    }
    if (
      i === all.length - 1 &&
      m.role === 'assistant' &&
      !m.attachments?.length &&
      questions?.some((q) => q.title === m.text)
    )
      continue;
    const mine = m.role === 'user';
    const sent = mine && !!sentId && sentId === m.idempotencyKey;
    const arriving = sent ? delivery === 'sending' : !mine && m.id === replyId;
    const same =
      !!i &&
      all[i - 1].role === m.role &&
      !all[i - 1].boundary &&
      dateFor(all[i - 1]) === stamp &&
      Math.abs((m.timestampMs || 0) - (all[i - 1].timestampMs || 0)) < THREAD_TIME_GAP_MS;
    const clock = m.timestampMs ? shortTime(new Date(m.timestampMs)) : undefined;
    lines.push(
      <article
        data-at={i}
        key={rowKey(mine && m.idempotencyKey ? 'sent-' + m.idempotencyKey : m.id)}
        className={[
          mine ? 'mine' : m.role === 'assistant' ? readingClass(m.text) : '',
          arriving ? 'arriving' : '',
          same ? 'grouped' : '',
        ].join(' ')}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            actions.current.dismiss();
          }
        }}
        tabIndex={-1}
        onContextMenu={(e) => {
          if (
            !window.getSelection()?.toString() &&
            e.target instanceof Element &&
            e.target.closest('.bubble')
          ) {
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
          }
        }}
        onClick={(e) => {
          if (
            e.target instanceof Element &&
            !e.target.closest('button') &&
            e.target.closest('.bubble') &&
            !window.getSelection()?.toString()
          ) {
            e.currentTarget.focus({ preventScroll: true });
          }
        }}
      >
        {m.text.trim() &&
        !mine &&
        i === all.length - 1 &&
        m.role === 'assistant' &&
        (liveTail || (seed.current.open && m.text.startsWith(seed.current.text))) ? (
          <PacedBubble text={m.text} live={liveTail} seed={seed} />
        ) : (
          m.text.trim() && (
            <div className="bubble" dir="auto">
              {mine ? <OwnText text={m.text} actions={actions} /> : <Prose text={m.text} />}
              {sent && (
                <span
                  className={
                    'delivery ' +
                    (delivery === 'sending' ? 'waiting' : delivery !== 'sent' ? 'unconfirmed' : 'delivered')
                  }
                  role="status"
                >
                  {delivery === 'sending' ? (
                    <Clock3 aria-label="正在发送" />
                  ) : delivery !== 'sent' ? (
                    <CloudOff aria-label={delivery === 'rejected' ? t('Not sent') : unconfirmedSendLabel} />
                  ) : (
                    <Check aria-label="已发送" />
                  )}
                </span>
              )}
            </div>
          )
        )}
        {m.attachments?.map((a, i) => (
          <Thumbnail key={i} item={a} open={() => actions.current.open(a)} artifactIssue={artifactIssue} />
        ))}
        {m.text.trim() && (
          <>
            <button
              className="more"
              aria-label="消息操作"
              onClick={(e) => e.currentTarget.closest('article')?.focus({ preventScroll: true })}
            >
              <Ellipsis />
            </button>
            <div className="tools">
              {clock && <time>{clock}</time>}
              <button title={copied === m.id ? '已复制' : '复制'} onClick={() => actions.current.copy(m)}>
                {copied === m.id ? <Check /> : <Copy />}
              </button>
              {canWrite && (
                <button
                  title="引用回复"
                  disabled={replyDisabled}
                  onMouseDown={preserveSelection}
                  onClick={(event) => {
                    const text = selectedText(event.currentTarget, m.text);
                    if (!text) return actions.current.invalidSelection();
                    actions.current.reply(text);
                  }}
                >
                  <Reply /><span className="quoteSelection">{t('Quote selection')}</span>
                </button>
              )}
              {local && (
                <button
                  title="加入其他对话的草稿"
                  onMouseDown={preserveSelection}
                  onClick={(event) => {
                    const text = selectedText(event.currentTarget, m.text);
                    if (!text) return actions.current.invalidSelection();
                    // Restore focus to the row even if a touch-style menu
                    // hides the button as soon as its dialog opens.
                    event.currentTarget.closest('article')?.focus({ preventScroll: true });
                    actions.current.forward(text);
                  }}
                >
                  <Forward />
                </button>
              )}
            </div>
          </>
        )}
      </article>,
    );
  }
  receiptAfter(all.length - 1);
  return lines;
});
