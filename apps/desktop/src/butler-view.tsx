import { useEffect, useRef } from 'react';
import { ChevronRight } from 'lucide-react';
import { CatMark } from './brand';
import type { Butler } from './butler';
import type { Workspace } from './model';

// One line above the list: the cat says what the visible Agents are doing.
// A request this viewer can answer shows it as the attention reminder.
export function ButlerLine({ state, open }: { state: Butler; open?: () => void }) {
  const urgent = state.waiting > 0;
  const className = urgent ? 'butler banner attention' : 'butler';
  return (
    <div aria-live={urgent ? 'polite' : 'off'} aria-atomic="true">
      {open ? (
        <button className={className} onClick={open}>
          <CatMark />
          <span>{state.sentence}</span>
          <ChevronRight aria-hidden="true" />
        </button>
      ) : (
        <p className={className}>
          <CatMark />
          <span>{state.sentence}</span>
        </p>
      )}
    </div>
  );
}

// A slow catalog hides an Agent for a moment. Keep the last settled line
// briefly instead of flickering to an absent roster.
export function useSettled(state: Butler, hold = 15000) {
  const last = useRef({ state, at: Date.now() });
  if (!state.unsettled) last.current = { state, at: Date.now() };
  const kept = last.current;
  return state.unsettled && !kept.state.unsettled && Date.now() - kept.at < hold ? kept.state : state;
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
