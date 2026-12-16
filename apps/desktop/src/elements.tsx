import {
  memo,
  useRef,
  useState,
  useEffect,
  useLayoutEffect,
  Children,
  createElement,
  isValidElement,
  type ReactNode,
} from 'react';
import { X, Copy, Check } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { literalMatches } from '../../mobile/src/chat/text-matches';
import { withoutAppDirectives } from './directives';
import { MessageTable } from './message-table';

export function Popup({
  title,
  close,
  stable,
  children,
}: {
  stable?: boolean;
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  // Close while the dialog is still attached. The browser can then return
  // keyboard focus to its trigger, unless navigation removed that trigger.
  useLayoutEffect(() => {
    const el = ref.current!;
    el.showModal();
    if (window.matchMedia('(pointer: fine)').matches)
      el.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
      aria-label={title}
      className={stable ? 'stable' : undefined}
      ref={ref}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="inner">
        <header>
          <h2>{title}</h2>
          <button aria-label="关闭" onClick={close}>
            <X />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}

// A visible name and its number live in separate elements so the number
// survives truncation. A literal search can span both.
export function splitLabelMatch(name: string, suffix: string, match?: string) {
  const term = match?.trim();
  if (!term || !suffix) return [match];
  const start = literalMatches(term).first(name + suffix);
  if (start < 0) return [match];
  const split = Math.max(0, name.length - start);
  return [term.slice(0, split), term.slice(split)];
}

// Highlight literal text after Markdown parsing. Query characters never
// become syntax in the message or executable markup.
export function Highlight({ children, match }: { children: ReactNode; match?: string }) {
  const term = match?.trim();
  if (!term) return children;
  const matches = literalMatches(term);
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child;
    const offset = matches.first(child);
    if (offset < 0) return child;
    return (
      <>
        {child.slice(0, offset)}
        <mark>{child.slice(offset, offset + term.length)}</mark>
        {child.slice(offset + term.length)}
      </>
    );
  });
}
// Preserve the author's numbering and text when copying a chapter title.
function ChapterHeading({ children }: { children?: ReactNode }) {
  return (
    <h3>
      {Children.map(children, (part, index) => {
        if (index || typeof part !== 'string') return part;
        const prefix = /^\d{1,3}[.)、．]?\s+(?=\S|$)/u.exec(part)?.[0];
        if (!prefix) return part;
        return (
          <>
            <span className="chapterNumber">{prefix}</span>
            {part.slice(prefix.length)}
          </>
        );
      })}
    </h3>
  );
}

// Agents write GitHub-flavored Markdown (tables, task lists, strikethrough).
// Links stay text: chat content never navigates or fetches.
const plugins = [remarkGfm];
// Search marks text inside each block, keeping its alignment and task state.
const marked = (tag: 'p' | 'li' | 'td' | 'th', match: string) =>
  function Marked({ node: _, children, ...rest }: { node?: unknown; children?: ReactNode }) {
    return createElement(tag, rest, <Highlight match={match}>{children}</Highlight>);
  };

// A fenced block names its language and copies its own text.
function CodeBlock({ children }: { children?: ReactNode }) {
  const body = useRef<HTMLPreElement>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1400);
    return () => clearTimeout(timer);
  }, [done]);
  const code = Children.toArray(children).find(isValidElement) as
    { props: { className?: string } } | undefined;
  const language = /language-([\w+#.-]{1,24})/.exec(code?.props.className ?? '')?.[1];
  return (
    <div className="codeBlock">
      <div className="codeBar">
        <span>{language || '代码'}</span>
        <button
          className={done ? 'done' : undefined}
          aria-label={done ? '已复制代码' : '复制代码'}
          onClick={async () => {
            const text = body.current?.textContent?.replace(/\n$/, '');
            if (!text) return;
            try {
              await navigator.clipboard.writeText(text);
              setDone(true);
            } catch {
              /* The clipboard stays unchanged; nothing else depends on it. */
            }
          }}
        >
          {done ? <Check /> : <Copy />}
          {done ? '已复制' : '复制'}
        </button>
      </div>
      <pre ref={body}>{children}</pre>
    </div>
  );
}

export const Prose = memo(function Prose({ text, match }: { text: string; match?: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={plugins}
      components={{
        h3: ChapterHeading,
        pre: CodeBlock,
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ children }) => <span>{children}</span>,
        table: MessageTable,
        ...(match && {
          p: marked('p', match),
          li: marked('li', match),
          td: marked('td', match),
          th: marked('th', match),
        }),
      }}
    >
      {withoutAppDirectives(text)}
    </Markdown>
  );
});
