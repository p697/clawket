import type { UiHost } from '@clawket/inbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Conversation } from './conversation/conversation';
import { Home } from './home/home';
import { t } from './i18n/t';
import { useWide } from './layout';
import { type Store, useStore } from './store/store';

/** Length of `--slow`. The page that leaves is drawn until it is gone. */
const LEAVING_MS = 340;

export function App({ host, store }: { host: UiHost; store: Store }) {
  const { rows, ready, convs } = useStore(store);
  const wide = useWide();
  const [opened, setOpened] = useState<string>();
  const [leaving, setLeaving] = useState<string>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const shown = rows.find(({ key }) => key === (opened ?? leaving));

  const open = (key: string) => {
    clearTimeout(timer.current);
    setLeaving(undefined);
    setOpened(key);
  };
  const back = () => {
    clearTimeout(timer.current);
    setLeaving(opened);
    setOpened(undefined);
    timer.current = setTimeout(() => setLeaving(undefined), host.look.reduceMotion ? 0 : LEAVING_MS);
  };
  // Beside the list there is always one to read: what needs you first, then what is new.
  useLayoutEffect(() => {
    if (!wide || shown || !rows.length) return;
    setOpened((rows.find(({ item }) => item.mine) ?? rows.find(({ item }) => item.unread) ?? rows[0]!).key);
  }, [wide, shown, rows]);
  const latest = useRef(back);
  latest.current = back;
  useEffect(() => host.on((message) => {
    if (message.t === 'back') latest.current();
  }), [host]);
  useEffect(() => {
    if (shown) store.read(shown);
  }, [store, shown?.key]);

  return (
    <div className="app">
      <div className={!wide && opened ? 'pane left behind' : 'pane left'}>
        <Home rows={rows} ready={ready} current={wide ? shown?.key : undefined} open={open} />
      </div>
      {(wide || shown) && (
        <div className={!wide && !opened ? 'pane right leaving' : 'pane right'} key={wide ? 'beside' : 'over'}>
          {shown ? (
            <Conversation key={shown.key} row={shown} conv={convs[shown.key]} back={wide ? undefined : back} />
          ) : (
            <div className="empty">
              <p>{t('home.pickOne')}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
