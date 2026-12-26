import type { AgentId, Open, UiHost } from '@clawket/inbox';
import { useEffect, useState } from 'react';
import { useLayer } from '../layers';
import { NEW } from '../store/drafts';
import { useStore } from '../store/hooks';
import type { Start } from './recipients';

/** The shell can ask for a new conversation while the app is open, or leave the request in the boot state. */
export function useCreate(host: UiHost) {
  const store = useStore();
  const [from, start] = useState<Start>();
  const close = () => start(undefined);
  useLayer(close, { view: 'new', on: !!from });
  const create = (agent?: AgentId, places?: ReadonlySet<string>) => start({ agent, places, tapped: true });
  useEffect(() => {
    const hear = (open: Open) => {
      if (open.do === 'home' || open.do === 'conv') return start(undefined);
      if (open.do !== 'new' && open.do !== 'share') return;
      if (open.do === 'share') {
        const { text, id, pics } = open;
        store.addDraft(NEW, { text, pics, shares: [{ id, text, pics: pics.map((pic) => pic.id) }] });
        host.send({ t: 'share/done', id: open.id });
      } else if (open.draft) store.addDraft(NEW, { text: open.draft });
      const item = open.do === 'new' ? store.now().rows.find((row) => row.key === open.key)?.item : undefined;
      start({
        tapped: false, agent: item?.agent,
        ...(open.do === 'new' && open.start && open.start !== 'skills' && {
          shortcut: { what: open.start, done: () => start((now) => now && { ...now, shortcut: undefined }) },
        }),
        ...(item && item.place.kind !== 'none' && { places: new Set([item.place.id]) }),
      });
      host.send({ t: 'opened' });
    };
    if (host.open) hear(host.open);
    return host.on((message) => { if (message.t === 'open') hear(message.open); });
  }, [host, store]);
  return { from, create, close };
}
