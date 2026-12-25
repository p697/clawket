import { useRef, useState } from 'react';
import { useSources, useStore } from '../store/hooks';
import type { SourceView } from '../store/sources';

interface Page {
  /** The `hello` it belongs to. The next one drops the rows of every page, so the pages begin anew. */
  epoch: number;
  cursor?: string;
  is: 'busy' | 'ready' | 'failed' | 'end';
}

/**
 * Conversations from before the window of the list, one page of every computer at a time. Only ever as far as the
 * user goes: scrolling asks for the next page, and after a failure only the button does.
 */
export function useOlder(): { has: boolean; isBusy: boolean; load: (again?: 'again') => void } {
  const store = useStore();
  const sources = useSources();
  const pages = useRef(new Map<string, Page>());
  const [, draw] = useState(0);
  const pageOf = ({ epoch, id }: SourceView): Page | undefined => {
    const page = pages.current.get(id);
    return page?.epoch === epoch ? page : undefined;
  };
  const open = sources.filter((view) => view.phase === 'live' && view.more && view.host?.can.list && pageOf(view)?.is !== 'end');
  const load = (again?: 'again') => {
    for (const view of open) {
      const { epoch, id } = view;
      const { cursor, is } = pageOf(view) ?? {};
      if (is === 'busy' || (is === 'failed' && !again)) continue;
      const set = (page: Page) => {
        pages.current.set(id, page);
        draw((count) => count + 1);
      };
      const asked: Page = { epoch, cursor, is: 'busy' };
      const settle = (page: Omit<Page, 'epoch'>) => {
        if (pages.current.get(id) === asked) set({ epoch, ...page });
      };
      set(asked);
      store.ask(id, 'list', { of: 'older', ...(cursor !== undefined && { cursor }) }).then(
        (page) => settle({ cursor: page.cursor, is: page.cursor === undefined ? 'end' : 'ready' }),
        // A cursor does not outlive its engine, so the next try begins anew. What is there already stays.
        () => settle({ is: 'failed' }),
      );
    }
  };
  return { has: open.length > 0, isBusy: open.some((view) => pageOf(view)?.is === 'busy'), load };
}
