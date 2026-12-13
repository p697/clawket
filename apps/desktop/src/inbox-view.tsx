import { CloudOff, LockKeyhole, Pin, X } from 'lucide-react';
import { Avatar } from './conversation';
import { clock, faceKey, faceLabel, listTitle, matchesAgent, needing, previewText } from './inbox';
import { names, type Agent, type Thread } from './model';
import type { draftPreview } from './outbox';

export function AgentFilters({
  agents,
  selected,
  unread,
  change,
  hostName,
}: {
  agents: Agent[];
  hostName: string;
  selected: string;
  unread: (t: Thread) => boolean;
  change: (filter: string) => void;
}) {
  const chosen = agents.find((a) => faceKey(a) === selected);
  const selectedLabel = chosen
    ? faceLabel(chosen, agents, hostName)
    : Object.entries(names).find(([id]) => id === selected)?.[1] || '已断开的 Agent';
  return (
    <>
      {agents.length > 1 && (
        <div className="agentFilters" role="group" aria-label="按 Agent 筛选">
          {agents.map((a) => {
            const active =
              selected === faceKey(a) ||
              (selected === a.backend && !agents.some((other) => other !== a && other.backend === a.backend));
            const label = faceLabel(a, agents, hostName);
            const hasUnread = a.connected && a.sessions.some(unread);
            return (
              <button
                key={a.id}
                aria-label={label + (hasUnread ? '，有未读对话' : '')}
                title={active ? '清除 ' + label + ' 筛选' : '只看 ' + label}
                aria-pressed={Boolean(selected) && matchesAgent(a, selected)}
                onClick={() => change(active ? '' : faceKey(a))}
              >
                <Avatar agent={a} />
                {hasUnread && <i />}
              </button>
            );
          })}
        </div>
      )}
      {selected && (
        <button className="agentChip" aria-label={`清除 ${selectedLabel} 筛选`} onClick={() => change('')}>
          <span>{selectedLabel}</span> <X />
        </button>
      )}
    </>
  );
}

export function InboxEntry({
  thread: t,
  agent,
  current,
  draft,
  reply,
  local,
  pinned,
  unread,
  source,
  open,
}: {
  thread: Thread;
  agent: Agent;
  current: boolean;
  draft: ReturnType<typeof draftPreview>;
  reply?: string;
  local: boolean;
  pinned: boolean;
  unread: boolean;
  source?: string;
  open: () => void;
}) {
  const title = listTitle(t, agent);
  const waiting = needing(t);
  const running = t.active && !waiting && agent.connected;
  return (
    <button className="entry" data-pinned={pinned || undefined} aria-current={current} onClick={open}>
      <Avatar agent={agent} />
      <span className="fill">
        <span className="line">
          <strong title={title}>{title}</strong>
          {t.mode === 'watch' && <LockKeyhole aria-label="只读" className="watch" />}
          {pinned && <Pin className="pinMark" aria-label="已置顶" />}
          {agent.reconnecting ? (
            <CloudOff className="watch" aria-label="正在重新连接" />
          ) : (
            <time>{clock(t.updated)}</time>
          )}
        </span>
        {source && (
          <small className="origin" title={source}>
            {source}
          </small>
        )}
        <span className="line preview">
          <span>
            {draft ? (
              <>
                <em>{draft.label}</em>
                {draft.text}
              </>
            ) : (
              <>
                {waiting ? (
                  <em>
                    {agent.machine || !local
                      ? '回原电脑处理'
                      : t.attention === 'input'
                        ? '等你回答'
                        : '待确认'}
                  </em>
                ) : running ? (
                  <span className="pulse" role="img" aria-label="进行中" />
                ) : null}
                {(!waiting && !t.active && reply) ||
                  previewText(t.preview) ||
                  (running ? '进行中' : t.direct === 'main' ? '发送第一条消息' : '查看对话')}
              </>
            )}
          </span>
          {unread && !agent.reconnecting && <i role="img" aria-label="未读" />}
        </span>
      </span>
    </button>
  );
}
