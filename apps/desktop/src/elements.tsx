import { memo, useRef, useLayoutEffect, Children, createElement, type ReactNode } from 'react';
import { X } from 'lucide-react';
import Markdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { withoutAppDirectives } from './directives';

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

// Highlight literal text after Markdown parsing. Query characters never
// become syntax in the message or executable markup.
export function Highlight({ children, match }: { children: ReactNode; match?: string }) {
  const term = match?.trim();
  if (!term) return children;
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu');
  return Children.map(children, (child) => {
    if (typeof child !== 'string') return child;
    const hit = pattern.exec(child);
    if (!hit) return child;
    return (
      <>
        {child.slice(0, hit.index)}
        <mark>{hit[0]}</mark>
        {child.slice(hit.index + hit[0].length)}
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
export const Prose = memo(function Prose({ text, match }: { text: string; match?: string }) {
  return (
    <Markdown
      skipHtml
      remarkPlugins={plugins}
      components={{
        h3: ChapterHeading,
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ children }) => <span>{children}</span>,
        table: ({ children }) => (
          <div className="table">
            <table>{children}</table>
          </div>
        ),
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
