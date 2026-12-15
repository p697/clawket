import { Fragment, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Search } from 'lucide-react';
import { Prose, Highlight } from './elements';
import { shortDay, shortTime } from './inbox';
import { formatSearchSnippet, sanitizeDisplayText } from '../../mobile/src/utils/message-display';
import { api, Failure } from './client';
import type { HistoryMatches, HistoryMessage } from './model';

type Context = { messages: HistoryMessage[]; focus: string };
export function MessageSearch({ target, inChat }: {
  target: { id: string; key: string };
  inChat?: (query: string) => void;
}) {
  const [query, edit] = useState('');
  const [matches, show] = useState<HistoryMatches>();
  const [context, view] = useState<Context>();
  const [error, warn] = useState('');
  const [busy, wait] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const focus = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  useEffect(() => {
    if (context) focus.current?.scrollIntoView({ block: 'center' });
    else input.current?.focus();
  }, [context]);
  async function lookup(ref?: string) {
    if (!query.trim() || busy) return;
    const n = ++seq.current;
    wait(true);
    warn('');
    try {
      if (ref) {
        const result = await api<Context>('messageContext', { ...target, ref });
        if (n !== seq.current) return;
        const messages = result.messages.flatMap((m) => {
          const text = m.role === 'assistant' ? sanitizeDisplayText(m.text) : m.text;
          return m.role === 'tool' || !text.trim() ? [] : [{ ...m, text }];
        });
        if (messages.some((m) => m.id === result.focus)) view({ ...result, messages });
        else warn('这条记录暂无可显示的内容。');
      } else {
        const result = await api<HistoryMatches>('findMessages', { ...target, query });
        if (n === seq.current) {
          show({
            ...result,
            hits: result.hits.flatMap((hit) => {
              const text = hit.mine ? hit.text : formatSearchSnippet(hit.text);
              return text ? [{ ...hit, text }] : [];
            }),
          });
        }
      }
    } catch (e) {
      if (n === seq.current)
        warn(
          e instanceof Failure && e.code === 'unsupported'
            ? '当前 OpenClaw 版本不支持搜索。'
            : ref
              ? '暂时无法打开这段记录，请重新搜索。'
              : '暂时无法搜索，请稍后再试。',
        );
    } finally {
      if (n === seq.current) wait(false);
    }
  }
  const today = new Date();
  const formatDate = (d: Date) => (d.toDateString() === today.toDateString() ? '今天' : shortDay(d, today));
  let priorDay = '';
  if (context)
    return (
      <>
        <button className="link" onClick={() => view(undefined)}>
          <ArrowLeft />
          返回搜索结果
        </button>
        <div className="excerpt">
          {context.messages.map((m) => {
            const current = m.id === context.focus;
            const time = m.timestampMs ? new Date(m.timestampMs) : undefined;
            const date = time ? formatDate(time) : '';
            const showDay = date && priorDay !== date;
            if (date) priorDay = date;
            return (
              <Fragment key={m.id}>
                {showDay && <small className="excerptDay">{date}</small>}
                <div ref={current ? focus : undefined} className={current ? 'match' : ''}>
                  <small title={time?.toLocaleString('zh-CN')}>
                    {m.role === 'user' ? '我' : m.role === 'system' ? '系统' : 'OpenClaw'}
                    {time ? ' · ' + shortTime(time) : ''}
                  </small>
                  {m.role === 'assistant' ? (
                    <Prose text={m.text} match={current ? query : undefined} />
                  ) : (
                    <p dir="auto">
                      <Highlight match={current ? query : undefined}>{m.text}</Highlight>
                    </p>
                  )}
                </div>
              </Fragment>
            );
          })}
        </div>
      </>
    );
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void lookup();
        }}
      >
        <div className="search otherSearch">
          <Search />
          <input
            type="search"
            aria-label="查找主对话"
            placeholder="输入关键词"
            maxLength={256}
            ref={input}
            value={query}
            onChange={(e) => {
              seq.current++;
              edit(e.currentTarget.value);
              show(undefined);
              warn('');
              wait(false);
            }}
          />
          <button className="link" disabled={!query.trim() || busy}>
            查找
          </button>
        </div>
      </form>
      {inChat && (
        <button className="link" onClick={() => inChat(query)}>
          只查找当前已加载的消息
        </button>
      )}
      <p role="status">
        {busy
          ? '正在查找…'
          : error ||
            (!matches
              ? '在 OpenClaw 主对话中查找，包括重置前保留的消息。'
              : matches.incomplete
                ? '部分记录暂时无法搜索。'
                : !matches.hits.length
                  ? '没有匹配的消息，试试完整的词或短句。'
                  : '')}
      </p>
      <div className="searchResults">
        {matches?.hits.map((m) => (
          <button className="choice searchHit" key={m.ref} disabled={busy} onClick={() => lookup(m.ref)}>
            <small>
              {m.mine ? '我' : 'OpenClaw'}
              {m.time ? ' · ' + formatDate(new Date(m.time)) + ' ' + shortTime(new Date(m.time)) : ''}
            </small>
            <span>
              <Highlight match={query}>{m.text}</Highlight>
            </span>
          </button>
        ))}
      </div>
    </>
  );
}
