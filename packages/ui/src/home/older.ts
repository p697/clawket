import { useRef, useState } from 'react';
import { useSources, useStore } from '../store/hooks';

type Page = { cursor?: string; is: 'busy' | 'ready' | 'failed' | 'end' };

/**
 * Conversations from before the window of the list, one page of every computer at a time. Only ever as far as the
 * user goes: scrolling asks for the next page, and after a failure only the button does.
 */
export function useOlder(): { has: boolean; isBusy: boolean; load: (again?: 'again') => void } {
  const store = useStore();
  const sources = useSources();
  const pages = useRef(new Map<string, Page>());
  const [, draw] = useState(0);
  const open = sources.filter(({ host, id, more, phase }) =>
    phase === 'live' && more && host?.can.list && pages.current.get(id)?.is !== 'end');
  const set = (id: string, page: Page) => {
    pages.current.set(id, page);
    draw((count) => count + 1);
  };
  const load = (again?: 'again') => {
    for (const { id } of open) {
      const { cursor, is } = pages.current.get(id) ?? {};
      if (is === 'busy' || (is === 'failed' && !again)) continue;
      set(id, { cursor, is: 'busy' });
      store.ask(id, 'list', { of: 'older', ...(cursor !== undefined && { cursor }) }).then(
        (page) => set(id, { cursor: page.cursor, is: page.cursor === undefined ? 'end' : 'ready' }),
        // A cursor does not outlive its engine, so the next try begins anew. What is there already stays.
        () => set(id, { is: 'failed' }),
      );
    }
  };
  return { has: open.length > 0, isBusy: open.some(({ id }) => pages.current.get(id)?.is === 'busy'), load };
}
