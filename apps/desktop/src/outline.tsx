import { useMemo, useState } from 'react';
import { Bookmark, ChevronRight, MessageCircle, Search } from 'lucide-react';
import { literalMatches, matchExcerpt, MAX_CHAT_QUERY_LENGTH } from '../../mobile/src/chat/text-matches';
import { Highlight, Popup } from './elements';
import { bubbleSelector, visibleText } from './visible-text';

type Entry = {
  target: HTMLElement;
  label: string;
  author?: string;
  text: string;
};

// Only index what this renderer already shows. Top-level Markdown headings are
// actual destinations. Code, quotes and tool payloads never supply new chapters.
export function visibleOutline(area: HTMLElement, agent: string) {
  const entries: Entry[] = [];
  const bubbles = area.querySelectorAll<HTMLElement>(bubbleSelector);
  for (const bubble of bubbles) {
    const reply = bubble.parentElement?.classList.contains('reply');
    const author = reply ? agent : '你';
    const start = entries.length;
    let entry: Entry = { target: bubble, label: '', text: '' };
    for (const part of bubble.childNodes) {
      const text = visibleText(part);
      if (part instanceof HTMLElement && reply && part.matches('h1,h2,h3,h4,h5,h6')) {
        const label = text.trim();
        if (label) {
          if (entry.text.trim()) entries.push(entry);
          entry = { target: part, label, text: '' };
        }
      }
      entry.text += text + ' ';
    }
    if (!entry.text.trim()) continue;
    entries.push(entry);
    // When an answer starts with a heading, the first chapter is also its
    // opening. Keep one destination and make it searchable by author.
    const first = entries[start];
    first.author = author;
    first.label ||= first.text.trim().slice(0, 160);
    first.text = author + ' ' + first.text;
  }
  return entries;
}

const PAGE = 80;

export function Outline({
  entries,
  jump,
  close,
}: {
  entries: Entry[];
  jump: (target: HTMLElement) => void;
  close: () => void;
}) {
  const [query, edit] = useState('');
  const [limit, expand] = useState(PAGE);
  const term = query.trim();
  const find = useMemo(() => literalMatches(term), [term]);
  const matches = useMemo(
    () => (term ? entries.filter((entry) => find.first(entry.text) >= 0) : entries),
    [entries, find, term],
  );
  return (
    <Popup stable title="对话目录" close={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (matches.length) jump(matches[0].target);
        }}
      >
        <div className="search otherSearch">
          <Search />
          <input
            type="search"
            aria-label="搜索当前已加载的消息和章节"
            placeholder="搜索消息或章节"
            value={query}
            maxLength={MAX_CHAT_QUERY_LENGTH}
            onChange={(e) => {
              edit(e.currentTarget.value);
              expand(PAGE);
            }}
          />
        </div>
      </form>
      <div className="searchResults" key={term}>
        {!matches.length && <p role="status">已加载的消息里没有匹配的内容。</p>}
        <ol className="contents">
          {matches.slice(0, limit).map(({ target, label, author, text }, index) => {
            const offset = term && find.first(label) < 0 ? find.first(text) : -1;
            const excerpt = offset >= 0 && matchExcerpt(text, offset, term.length);
            return (
              <li key={index}>
                <button className="choice" onClick={() => jump(target)}>
                  {author ? <MessageCircle /> : <Bookmark />}
                  <span className="fill">
                    <bdi>
                      <Highlight match={term}>{label}</Highlight>
                    </bdi>
                    {excerpt && (
                      <small dir="auto">
                        {excerpt.before}
                        <mark>{excerpt.hit}</mark>
                        {excerpt.after}
                      </small>
                    )}
                    {author && <small>{author}</small>}
                  </span>
                  <ChevronRight />
                </button>
              </li>
            );
          })}
        </ol>
        {matches.length > limit && (
          <button className="link" onClick={() => expand(limit + PAGE)}>
            显示更多
          </button>
        )}
      </div>
    </Popup>
  );
}
