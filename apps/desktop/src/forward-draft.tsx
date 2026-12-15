import { useMemo, useState, type KeyboardEvent } from 'react';
import { ChevronRight, Search } from 'lucide-react';
import { Avatar, ChatTitle } from './conversation';
import { clock } from './inbox';
import { filterRecipients, recipientChoices, recipientOrder } from './recipients';
import { quoteProjectLabel, quoteWithProject } from '../../mobile/src/chat/messageQuote';
import { t as chatText } from './copy';
import { identity, MAX_MESSAGE_CHARS, type Agent, type Thread } from './model';
import { changedSource, outgoingText, unresolved, type Draft, type Drafts } from './outbox';

export type Handoff = {
  text: string;
  source: string;
  epoch: number;
  attribution: string;
  project?: string;
  valid(): boolean;
};

function unavailable(draft: Draft | undefined, epoch: number) {
  if (!draft) return;
  if (draft.pending || unresolved(draft)) return '请先核对上一条消息';
  if (changedSource(draft, epoch)) return '请先核对原来的草稿';
  if (draft.quote) return '草稿里已有引用';
}

function navigateChoices(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  if (event.nativeEvent.isComposing || event.keyCode === 229) return;
  const target = event.target;
  if (!(target instanceof HTMLElement) || !target.matches('input[type="search"], button.choice')) return;
  event.preventDefault();
  const panel = event.currentTarget;
  const buttons = Array.from(panel.querySelectorAll<HTMLElement>('.destinations .choice:enabled'));
  const index = buttons.indexOf(target);
  if (event.key === 'ArrowDown') buttons[index + 1]?.focus();
  else if (index < 0) buttons[buttons.length - 1]?.focus();
  else if (index === 0) panel.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
  else buttons[index - 1]?.focus();
}

// Only populate an existing, explicitly chosen draft. No grant, session
// creation, attachment transfer or send is part of choosing a destination.
export function ForwardDraft({
  item,
  sessions,
  lookup,
  agents,
  hostName,
  drafts,
  open,
  warn,
}: {
  item: Handoff;
  sessions: Thread[];
  lookup(t: Thread): Agent;
  agents: Agent[];
  hostName: string;
  drafts: Drafts;
  open(t: Thread): void;
  warn(message: string): void;
}) {
  const [query, filter] = useState('');
  const [text, edit] = useState(item.text);
  const [includeProject, shareProject] = useState(false);
  const attribution = quoteWithProject(item.attribution, includeProject, item.project);
  const quote = useMemo(() => ({ text, attribution }), [attribution, text]);
  const length = useMemo(() => outgoingText({ text: '', quote }).length, [quote]);
  const term = query.trim();
  const ready = text.trim() && length <= MAX_MESSAGE_CHARS;
  const [order] = useState(() => recipientOrder(sessions, lookup, item.source));
  const choices = useMemo(
    () => recipientChoices(order, sessions, agents, hostName),
    [order, sessions, agents, hostName],
  );
  const matches = filterRecipients(choices, term);
  function choose(t: Thread) {
    const key = identity(t);
    const epoch = lookup(t).epoch ?? 0;
    const before = drafts.get(key);
    if (!item.valid()) return warn('来源对话已更换，请重新选择消息。');
    const issue = unavailable(before, epoch);
    if (issue) return warn(issue);
    const next = { text: '', ...before, epoch, quote };
    if (outgoingText(next).length > MAX_MESSAGE_CHARS) return warn('加上原草稿后过长，请缩短引用。');
    if (next.receipt === 'rejected') next.receipt = undefined;
    drafts.set(key, next);
    open(t);
  }
  return (
    <div className="forwardDraft" onKeyDown={navigateChoices}>
      <p>只加入下方文字，原有草稿会保留。点发送后才会发出。</p>
      <label className="quoteSource">
        {attribution}
        <textarea
          dir="auto"
          rows={3}
          aria-label="转交内容"
          value={text}
          onChange={(event) => {
            edit(event.target.value);
            warn('');
          }}
        />
      </label>
      {item.project && (
        <label className="check includeProject">
          <input type="checkbox" checked={includeProject} onChange={(event) => {
            shareProject(event.target.checked);
            warn('');
          }} />
          {quoteProjectLabel(chatText, item.project)}
        </label>
      )}
      {length > MAX_MESSAGE_CHARS && <p role="status">请缩短 {length - MAX_MESSAGE_CHARS} 个字符。</p>}
      {(choices.length > 5 || query) && (
        <label className="search otherSearch">
          <Search />
          <input
            type="search"
            placeholder="对话、Agent、项目或电脑"
            aria-label="搜索目标对话、Agent、项目或电脑"
            value={query}
            onChange={(event) => filter(event.target.value)}
          />
        </label>
      )}
      <div className="destinations">
        {matches.map(({ t, agent, title, label, ordinal, preview }) => {
          const key = identity(t);
          const before = drafts.get(key);
          const issue = unavailable(before, agent.epoch ?? 0);
          const state =
            issue || (before?.text || before?.image ? '保留原草稿' : t.mode === 'queue' ? '可加入队列' : '');
          return (
            <button className="choice" key={key} disabled={!ready || !!issue} onClick={() => choose(t)}>
              <Avatar agent={agent} />
              <span className="fill">
                <ChatTitle title={title} ordinal={ordinal} context={label} />
                {label && <small>{label}</small>}
                {ordinal && (
                  <small>{[clock(t.updated), preview].filter(Boolean).join(' · ')}</small>
                )}
                {state && <small>{state}</small>}
              </span>
              {!issue && <ChevronRight />}
            </button>
          );
        })}
      </div>
      {!matches.length && (
        <p role="status">{term ? '没有匹配的对话。' : '暂无可转交的对话。请先连接 Agent 或新建对话。'}</p>
      )}
    </div>
  );
}
