import { memo, useRef, useEffect, Children, type ReactNode } from 'react';
import { X } from 'lucide-react';
import Markdown from 'react-markdown';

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
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    if (window.matchMedia('(pointer: fine)').matches)
      el.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
    return () => el.close();
  }, []);
  return (
    <dialog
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
export const Prose = memo(function Prose({ text, match }: { text: string; match?: string }) {
  return (
    <Markdown
      skipHtml
      components={{
        img: ({ alt }) => <span>{alt}</span>,
        a: ({ children }) => <span>{children}</span>,
        ...(match && {
          p: ({ children }: { children?: ReactNode }) => (
            <p>
              <Highlight match={match}>{children}</Highlight>
            </p>
          ),
        }),
      }}
    >
      {text}
    </Markdown>
  );
});
