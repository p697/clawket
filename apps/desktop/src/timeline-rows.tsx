import { memo, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  Check,
  Clock3,
  Ellipsis,
  CloudOff,
  ChevronRight,
  CheckCheck,
  Forward,
  FileText,
  ImageIcon,
  Maximize2,
  Copy,
  Reply,
} from 'lucide-react';
import type { ChatMessage } from '@clawket/agent-protocol';
import type { History, HistoryMessage } from './model';
import { Prose } from './elements';
import { shortTime, shortDay } from './inbox';
import { PacedBubble, type StreamSeed } from './stream';
import { THREAD_TIME_GAP_MS, formatThreadTimestamp } from '../../mobile/src/screens/Thread/timestamps';
import { timeLineBefore, type TimeCursor } from './rhythm';

export const readingClass = (text: string) => (text.length >= 560 ? 'reply long' : 'reply');

export type FilePart = NonNullable<ChatMessage['attachments']>[number];
export function Thumbnail({ item, open }: { item: FilePart; open: () => void }) {
  const src = imageSource(item);
  const [size, setSize] = useState('');
  return (
    <button
      className={src ? 'file photo' : 'file'}
      title={item.name}
      onClick={open}
      disabled={!src && !item.artifactId && !item.content}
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
    </button>
  );
}
// A long message of one's own folds after six lines, as on mobile.
function OwnText({ text }: { text: string }) {
  const body = useRef<HTMLSpanElement>(null);
  const [folded, fold] = useState(true);
  const [long, setLong] = useState(false);
  useLayoutEffect(() => {
    const el = body.current;
    if (!el || !folded) return;
    const measure = () => setLong(el.scrollHeight > el.clientHeight + 1);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [text, folded]);
  return (
    <>
      <span ref={body} className={folded ? 'said folded' : 'said'}>
        {text}
      </span>
      {long && folded && (
        <button
          className="unfold"
          onClick={(e) => {
            e.stopPropagation();
            fold(false);
          }}
        >
          展开全文
        </button>
      )}
    </>
  );
}
export const imageSource = (i: FilePart) =>
  i.content && /^image\/(png|jpeg|webp|gif)$/.test(i.mimeType)
    ? 'data:' + i.mimeType + ';base64,' + i.content
    : undefined;
// Keep large outputs and JSON serialization out of the collapsed timeline.
function Step({ message, single }: { message: ChatMessage; single: boolean }) {
  const [open, setOpen] = useState(false);
  const { tool } = message;
  return (
    <details className={single ? 'steps' : undefined} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {tool?.name === 'read' ? '读取文件' : tool?.name || '工具'} ·{' '}
        {
          {
            running: '进行中',
            error: '出错',
            success: '已完成',
            unknown: '记录',
          }[tool?.status || 'unknown']
        }
        <ChevronRight />
      </summary>
      {open && (
        <pre>
          {[tool?.summary, tool?.input, tool?.output ?? message.text]
            .filter(Boolean)
            .map((x) => (typeof x === 'string' ? x : JSON.stringify(x, null, 2)))
            .join('\n')}
        </pre>
      )}
    </details>
  );
}

function Steps({ group }: { group: ChatMessage[] }) {
  const [open, setOpen] = useState(false);
  if (group.length === 1) return <Step message={group[0]} single />;
  const failed = group.some((m) => m.tool?.status === 'error');
  const running = group.some((m) => m.tool?.status === 'running');
  const done = group.every((m) => m.tool?.status === 'success');
  return (
    <details className="steps" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {done ? <CheckCheck /> : running ? <span className="pulse" /> : null}
        {failed ? '有步骤出错 · ' : running ? '执行中 · ' : done ? '已完成 ' : '工具调用 · '}
        {group.length} 个步骤 <ChevronRight />
      </summary>
      {open && group.map((m, i) => <Step key={m.id + ':' + i} message={m} single={false} />)}
    </details>
  );
}

// Show actions beside a short bubble's last line, or under a reply that
// fills the reading measure. Keep them inside the visible scrollport, where
// a pointer or a touch can still reach them.
function placeActions(row: HTMLElement) {
  const menu = row.querySelector<HTMLElement>('.tools');
  const viewport = row.closest('.timeline')?.getBoundingClientRect();
  if (!menu || !viewport) return;
  const bounds = row.getBoundingClientRect();
  const bubble = (row.querySelector('.bubble') ?? row).getBoundingClientRect();
  const mine = row.classList.contains('mine');
  const beside = (mine ? bubble.left - viewport.left : viewport.right - bubble.right) > menu.offsetWidth + 16;
  const height = menu.offsetHeight;
  let desired = beside ? bubble.bottom - height : bubble.bottom + 4;
  if (!beside && desired + height > viewport.bottom - 6) desired = bubble.top - height - 4;
  const top = Math.max(viewport.top + 6, Math.min(desired, viewport.bottom - height - 6));
  menu.classList.toggle('beside', beside);
  menu.style.top = top - bounds.top + 'px';
}

export type RowActions = {
  retry(): void;
  find(): void;
  dismiss(): void;
  open(item: FilePart): void;
  forward(text: string): void;
  copy(message: ChatMessage): void;
  reply(text: string): void;
};
type Props = {
  all: HistoryMessage[];
  /** Drains the saved reply from where the live reply stopped. */
  seed: RefObject<StreamSeed>;
  /** The newest saved reply is still being written. */
  liveTail: boolean;
  questions?: History['questions'];
  actions: RefObject<RowActions>;
  local: boolean;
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
  questions,
  actions,
  local,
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
  for (let i = 0; i < all.length; i++) {
    const m = all[i];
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
    if (m.role === 'tool') {
      const start = i;
      while (all[i + 1]?.role === 'tool' && (!dateFor(all[i + 1]) || dateFor(all[i + 1]) === stamp)) i++;
      lines.push(<Steps key={rowKey(m.id)} group={all.slice(start, i + 1)} />);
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
    const arriving = sent || (!mine && m.id === replyId);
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
        onMouseEnter={(e) => placeActions(e.currentTarget)}
        onFocus={(e) => {
          if (e.target === e.currentTarget || e.target.closest('.more')) placeActions(e.currentTarget);
        }}
        onContextMenu={(e) => {
          if (
            !window.getSelection()?.toString() &&
            e.target instanceof Element &&
            e.target.closest('.bubble')
          ) {
            e.preventDefault();
            e.currentTarget.focus({ preventScroll: true });
            placeActions(e.currentTarget);
          }
        }}
        onClick={(e) => {
          if (
            e.target instanceof Element &&
            e.target.closest('.bubble') &&
            !window.getSelection()?.toString()
          ) {
            e.currentTarget.focus({ preventScroll: true });
            placeActions(e.currentTarget);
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
              {mine ? <OwnText text={m.text} /> : <Prose text={m.text} />}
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
                    <CloudOff aria-label={delivery === 'rejected' ? '未发送' : '发送待确认'} />
                  ) : (
                    <Check aria-label="已发送" />
                  )}
                </span>
              )}
            </div>
          )
        )}
        {m.attachments?.map((a, i) => (
          <Thumbnail key={i} item={a} open={() => actions.current.open(a)} />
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
                  onClick={() => actions.current.reply(m.text)}
                >
                  <Reply />
                </button>
              )}
              {local && (
                <button title="转交其他 Agent" onClick={() => actions.current.forward(m.text)}>
                  <Forward />
                </button>
              )}
            </div>
          </>
        )}
      </article>,
    );
  }
  return lines;
});
