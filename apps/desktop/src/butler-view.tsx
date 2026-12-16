import { useEffect, useRef, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { CatMark } from './brand';
import { needsStatusPicker, statusLine, type Butler } from './butler';
import type { Workspace } from './model';

// One line above the list: the cat says what the visible Agents are doing.
// A request this viewer can answer shows it as the attention reminder.
export function ButlerLine({ state, outside, open, transient }: {
  state: Butler; outside?: boolean; open?: () => void; transient?: boolean;
}) {
  const previous = useRef<ReturnType<typeof statusLine> | undefined>(undefined);
  const [, refresh] = useState(0);
  const line = statusLine(state, previous.current, Date.now());
  useEffect(() => {
    // Never extend a chat-only observation into a later disconnected view.
    previous.current = transient ? undefined : line;
  }, [line, transient]);
  useEffect(() => {
    if (line.until === undefined) return;
    const id = window.setTimeout(() => {
      previous.current = undefined;
      refresh((n) => n + 1);
    }, Math.max(0, line.until - Date.now()));
    return () => window.clearTimeout(id);
  }, [line.until]);
  const urgent = state.waiting > 0;
  const className = urgent ? 'butler banner attention' : 'butler';
  return (
    <div aria-live={urgent ? 'polite' : 'off'} aria-atomic="true">
      {open ? (
        <button className={className} onClick={open} aria-haspopup={needsStatusPicker(state) ? 'dialog' : undefined}>
          <CatMark />
          <span>{outside && '全部对话 · '}{line.sentence}</span>
          <ChevronRight aria-hidden="true" />
        </button>
      ) : (
        <p className={className}>
          <CatMark />
          <span>{line.sentence}</span>
        </p>
      )}
    </div>
  );
}

export function NotifySwitch({ enabled, change }: { enabled: boolean; change: (value: boolean) => void }) {
  return (
    <div className="inboxOptions">
      <label>
        有事时通知我
        <input
          type="checkbox"
          role="switch"
          checked={enabled}
          onChange={(e) => change(e.target.checked)}
        />
      </label>
    </div>
  );
}

// The tray or a system notification asked the owner's window to show one
// conversation. `open` reports whether that conversation is listed yet; a
// request is handled once and the host drops it after a few seconds.
export function useOpenRequest(
  request: Workspace['open'],
  open: (scope: string) => boolean,
  tick: number,
  refresh?: () => Promise<unknown>,
) {
  const handled = useRef(0);
  const latest = useRef(open);
  latest.current = open;
  useEffect(() => {
    if (!request || !Number.isSafeInteger(request.n) || request.n <= handled.current) return;
    if (typeof request.scope === 'string' && latest.current(request.scope)) handled.current = request.n;
  }, [request?.n, request?.scope, tick]);
  // A click in the tray brings the window forward. Read at once rather than
  // waiting for the next poll.
  useEffect(() => {
    if (!refresh) return;
    const wake = () => void refresh().catch(() => {});
    window.addEventListener('focus', wake);
    return () => window.removeEventListener('focus', wake);
  }, [refresh]);
}
