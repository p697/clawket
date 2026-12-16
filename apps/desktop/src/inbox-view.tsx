import { useLayoutEffect, useRef, useState } from 'react';
import { numberedLabel, type RecipientLabel } from '../../mobile/src/chat/recipientLabels';
import { literalMatches } from '../../mobile/src/chat/text-matches';
import { ChevronLeft, ChevronRight, CloudOff, LockKeyhole, Pin, X } from 'lucide-react';
import { Avatar, ChatTitle } from './conversation';
import { Highlight, splitLabelMatch } from './elements';
import {
  clock,
  contactMatch,
  draftSnippet,
  faceKey,
  faceName,
  listTitle,
  matchesAgent,
  matchingLine,
  type inboxPreview,
} from './inbox';
import { names, type Agent, type Thread } from './model';

type AgentScope = {
  agents: Agent[];
  hostName: string;
  selected: string;
  change: (filter: string) => void;
};

export function AgentChip({ agents, selected, change, hostName, compact }: AgentScope & { compact?: boolean }) {
  const chosen = agents.find((a) => faceKey(a) === selected);
  const face = chosen && faceName(chosen, agents, hostName);
  const selectedLabel =
    face?.label || Object.entries(names).find(([id]) => id === selected)?.[1] || '已断开的 Agent';
  return (
    <button
      className="agentChip"
      title={`清除 ${selectedLabel} 列表筛选`}
      aria-label={`清除 ${selectedLabel} 筛选`}
      onClick={() => change('')}
    >
      {chosen && face?.ordinal ? (
        <>
          <span>{!compact && '只看 '}{names[chosen.backend]} · <bdi>{face.short}</bdi></span>
          <span className="number">{face.ordinal}</span>
          {face.host && <span className="source">· <bdi>{face.host}</bdi></span>}
        </>
      ) : (
        <span>{!compact && '只看 '}{selectedLabel}</span>
      )}
      <X />
    </button>
  );
}

export function AgentFilters({
  agents,
  selected,
  unread,
  change,
  hostName,
}: AgentScope & { unread: (t: Thread) => boolean }) {
  const strip = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(0);
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);
  const labels = agents.length >= 4 || new Set(agents.map((a) => a.backend)).size < agents.length;
  useLayoutEffect(() => {
    const row = strip.current;
    if (!row?.parentElement) return;
    const rail = row.parentElement;
    const edges = () => {
      setLeft(row.scrollLeft > 1);
      setRight(row.scrollLeft + row.clientWidth < row.scrollWidth - 1);
    };
    const measure = () => {
      // Size against the full rail. At rest each avatar and its distinguishing
      // number must fit together, including after a resize or a keyboard jump.
      const style = getComputedStyle(row);
      const gap = parseFloat(style.columnGap);
      const room = rail.clientWidth - 2 * parseFloat(style.paddingLeft) + gap;
      const cell = parseFloat(style.getPropertyValue('--cell')) + gap;
      const arrows = 2 * parseFloat(style.getPropertyValue('--arrow'));
      setColumns(agents.length * cell <= room ? 0 : Math.max(1, Math.floor((room - arrows) / cell)));
      edges();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(rail);
    observer.observe(row);
    row.addEventListener('scroll', edges);
    measure();
    return () => {
      row.removeEventListener('scroll', edges);
      observer.disconnect();
    };
  }, [agents.length, labels, columns]);
  function move(direction: number) {
    const row = strip.current;
    if (row) row.scrollBy({ left: direction * row.clientWidth });
  }
  if (agents.length < 2) return null;
  const crowded = columns > 0;
  return (
    <div className="agentRail">
      {crowded && (
        <button disabled={!left} onClick={() => move(-1)} aria-label="向左查看 Agent">
          <ChevronLeft />
        </button>
      )}
      <div
        className={'agentFilters' + (labels ? ' labeled' : '')}
        ref={strip}
        role="group"
        aria-label="按 Agent 筛选"
        onKeyDown={(event) => {
          const { key, target, currentTarget } = event;
          if (!(target instanceof HTMLButtonElement) || event.nativeEvent.isComposing) return;
          const item =
            key === 'ArrowLeft'
              ? target.previousElementSibling
              : key === 'ArrowRight'
                ? target.nextElementSibling
                : key === 'Home'
                  ? currentTarget.firstElementChild
                  : key === 'End'
                    ? currentTarget.lastElementChild
                    : null;
          if (item instanceof HTMLButtonElement) {
            event.preventDefault();
            item.focus();
          }
        }}
      >
        {agents.map((a) => {
          const active =
            selected === faceKey(a) ||
            (selected === a.backend && !agents.some((other) => other !== a && other.backend === a.backend));
          const { label, short, ordinal } = faceName(a, agents, hostName);
          const hasUnread = a.connected && a.sessions.some(unread);
          return (
            <button
              key={a.id}
              style={crowded ? { flexBasis: `calc((100% + var(--gap)) / ${columns} - var(--gap))` } : undefined}
              aria-label={label + (hasUnread ? '，有未读对话' : '')}
              title={active ? '清除 ' + label + ' 筛选' : '只看 ' + label}
              aria-pressed={Boolean(selected) && matchesAgent(a, selected)}
              onClick={() => change(active ? '' : faceKey(a))}
            >
              <span className="face">
                <Avatar agent={a} />
                {hasUnread && <i />}
              </span>
              {labels && (
                <small>
                  <span>{short}</span>
                  {ordinal}
                </small>
              )}
            </button>
          );
        })}
      </div>
      {crowded && (
        <button disabled={!right} onClick={() => move(1)} aria-label="向右查看 Agent">
          <ChevronRight />
        </button>
      )}
    </div>
  );
}

export function InboxEntry({
  thread: t,
  running,
  agent,
  current,
  preview,
  contact,
  recipient,
  query,
  status,
  write,
  pinned,
  unread,
  source,
  sourceHit,
  open,
}: {
  thread: Thread;
  running: boolean;
  agent: Agent;
  current: boolean;
  preview: ReturnType<typeof inboxPreview>;
  contact: ReturnType<typeof faceName>;
  recipient?: RecipientLabel;
  query: string;
  status?: string;
  write: boolean;
  pinned: boolean;
  unread: boolean;
  source?: string;
  sourceHit?: string;
  open: () => void;
}) {
  const title = listTitle(t, agent);
  const context = contact.ordinal ? names[agent.backend] + ' · ' + contact.short : recipient?.text;
  const hint = contact.ordinal ? contact.label : context;
  const [nameMatch, numberMatch] = splitLabelMatch(
    context || '', contact.ordinal ? ' ' + contact.ordinal : '', contactMatch(query, agent, contact) || query,
  );
  const {
    drafts: [draft],
    message,
  } = preview;
  const match = matchingLine(preview, query);
  const extra = draft && match !== draft ? match : undefined;
  const reveal = sourceHit && !match && !numberMatch &&
    ![numberedLabel(title, recipient?.ordinal), context, status, source].some((text) =>
      text?.toLowerCase().includes(query),
    );
  const origin = [source, reveal && sourceHit].filter(Boolean).join(' · ');
  const snippet = (text: string) => {
    if (!query || !text) return text;
    const line = text.replace(/\s+/g, ' ');
    const found = literalMatches(query).preview(line);
    return <Highlight match={query}>{found ? found.before + found.hit + found.after : line}</Highlight>;
  };
  const readOnly = !write || t.mode === 'watch';
  return (
    <button className="entry" data-pinned={pinned || undefined} aria-current={current} onClick={open}>
      <Avatar agent={agent} />
      <span className="fill">
        <span className="line">
          <ChatTitle title={title} ordinal={recipient?.ordinal} match={query} context={hint} />
          {context && (
            <small className="recipient" title={hint}>
              <span><Highlight match={nameMatch}>{context}</Highlight></span>
              {contact.ordinal && <Highlight match={numberMatch}>{String(contact.ordinal)}</Highlight>}
            </small>
          )}
          {readOnly && <LockKeyhole aria-label="只读" className="watch" />}
          {pinned && <Pin className="pinMark" aria-label="已置顶" />}
          {agent.reconnecting ? (
            <CloudOff className="watch" aria-label="正在重新连接" />
          ) : (
            <time>{clock(t.updated)}</time>
          )}
        </span>
        {origin && (
          <small className="origin" title={origin}>
            {snippet(origin)}
          </small>
        )}
        <span className="line preview">
          <span>
            {status ? (
              <em>
                <Highlight match={query}>{status}</Highlight>
              </em>
            ) : running ? (
              <span className="pulse" role="img" aria-label="进行中" />
            ) : null}
            {draft ? (
              <>
                <em>
                  <Highlight match={query}>{draft.label}</Highlight>
                </em>
                {snippet(draftSnippet(draft.text, query))}
              </>
            ) : (
              snippet(message) ||
              (running ? '进行中' : !readOnly && t.direct === 'main' ? '发送第一条消息' : '查看对话')
            )}
          </span>
          {unread && !agent.reconnecting && <i role="img" aria-label="未读" />}
        </span>
        {extra && (
          <small className="matchPreview">
            <Highlight match={query}>{extra.label}</Highlight> · {snippet(extra.text)}
          </small>
        )}
      </span>
    </button>
  );
}
