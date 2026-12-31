import { levelOf, splitKey, type UiHost } from '@clawket/inbox';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { VoiceHost } from './composer/voice';
import { Conversation } from './conversation/conversation';
import { Create } from './create/create';
import { useCreate } from './create/use-create';
import { Home } from './home/home';
import { useLate } from './home/use-late';
import { t } from './i18n/t';
import { useEdgeBack } from './edge-back';
import { closeTop, useLayer, useLayers } from './layers';
import { useCompactList, useWide } from './layout';
import { Icon } from './parts/icons';
import { useFreeChoice } from './parts/free-choice';
import { afterPaint, Pictures } from './parts/pictures';
import { DetailPane } from './parts/sheet';
import { Toast } from './parts/toast';
import { useItems, useShared, useSource, useStore } from './store/hooks';
import type { Row } from './store/merge';

/** Length of `--slow`. The page that leaves is drawn until it is gone. */
const LEAVING_MS = 340;

/**
 * What stands beside the list until the user opens something: what needs them first, then what is new.
 * Never one of a 3.x connection, where reading a conversation starts the Agent on the computer. Only the
 * user may do that: section 13 of docs/4.0/unified-architecture.md.
 */
function firstOf(rows: readonly Row[]): Row | undefined {
  const free = rows.filter(({ level, source }) => source.kind !== 'connection' && level !== 'locked');
  return free.find(({ item }) => item.mine) ?? free.find(({ item }) => item.unread) ?? free[0];
}

/** A conversation that was made while nobody looked. Its name comes with it. */
function Reading({ of, back }: { of: string; back: () => void }) {
  const isAway = useSource(of)?.phase === 'old';
  return (
    <section className="conv">
      <header className="top">
        <button className="ib" data-back aria-label={t('parts.back')} onClick={back}><Icon name="back" size={22} /></button>
      </header>
      <div className="scroll"><div className="inner"><p className="notice">{t(isAway ? 'conv.notStored' : 'home.reading')}</p></div></div>
    </section>
  );
}

export function App({ host }: { host: UiHost }) {
  const store = useStore();
  const rows = useItems();
  const make = useCreate(host);
  const free = useFreeChoice(host);
  const ready = useShared((state) => state.ready);
  const openKey = useShared((state) => state.openKey);
  const opened = useShared((state) => state.opened);
  const wide = useWide();
  const compact = useCompactList();
  const [leaving, setLeaving] = useState<Row>();
  const [tapped, setTapped] = useState<Row>();
  const [pictures, setPictures] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // A conversation that only a search has found is not in the list, and its row is all there is until it was read.
  const shown = openKey === undefined ? leaving : opened ?? (tapped?.key === openKey ? tapped : undefined);

  const open = (row: Row) => {
    const { host: computer, key, level, source } = row;
    const show = () => {
      make.close();
      // Without `can.conv` the page of the phone reads it, also right after it was bought.
      if (source.kind === 'connection' && !computer.can.conv) return host.send({ t: 'page', page: { name: 'thread', key } });
      clearTimeout(timer.current);
      setLeaving(undefined);
      setTapped(row);
      store.open(key);
    };
    if (level === 'locked') {
      const { item } = row;
      free.locked({
        source, agent: item.agent, main: !!item.main, person: item.place.kind === 'person' ? item.place.id : undefined,
        permits: (access) => levelOf(access, item) === 'open',
        selected: show,
        pro: () => void host.ask({ t: 'pro', feature: 'conversation', key }).then(({ open }) => open && show(), () => undefined),
      });
    } else show();
  };
  const created = (key: string) => {
    make.close();
    const source = store.now().sources.find((one) => one.id === splitKey(key)?.source);
    if (source?.kind === 'connection' && !source.host?.can.conv) return host.send({ t: 'page', page: { name: 'thread', key } });
    store.open(key);
  };
  const back = () => {
    // Nothing lies above a list that has the conversation beside it.
    if (wide || openKey === undefined) return;
    clearTimeout(timer.current);
    setStarts(false);
    setLeaving(shown);
    store.close();
    timer.current = setTimeout(() => setLeaving(undefined), host.look.reduceMotion ? 0 : LEAVING_MS);
  };
  useLayoutEffect(() => {
    const first = !make.from && wide && openKey === undefined ? firstOf(rows) : undefined;
    if (first) store.open(first.key, 'page');
  }, [store, wide, openKey, rows, make.from]);
  const isOver = !wide && (!!make.from || openKey !== undefined);
  // The page starts with a conversation, so nothing slides over a list that was never seen.
  const [starts, setStarts] = useState(isOver);
  useLayer(back, { view: 'conv', on: isOver && !make.from });
  useEdgeBack(isOver, make.from ? make.close : back);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      // Escape of an input method, or of a field that had something to clear.
      if (event.key === 'Escape' && !event.isComposing && !event.defaultPrevented && closeTop()) event.preventDefault();
    };
    addEventListener('keydown', press);
    const off = host.on((message) => {
      if (message.t === 'back') closeTop();
    });
    return () => {
      removeEventListener('keydown', press);
      off();
    };
  }, [host]);

  const layers = useLayers();
  const pages = layers.flatMap(({ view }) => view ?? []);
  const view = pages.at(-1) ?? 'home';
  const depth = pages.length;
  const modal = depth < layers.length;
  useEffect(() => host.send({ t: 'nav', view, depth, modal, ...(view === 'conv' && { key: openKey }) }), [host, view, depth, modal, openKey]);

  const [can, setCan] = useState(host.can);
  useEffect(() => host.on((m) => { if (m.t === 'can') setCan(m.can); }), [host]);
  const showsDevices = can.pages?.includes('connections') === true;
  // A phone can boot before its old accounts are known. A provisional empty list is not its first frame.
  const awaitingAccounts = useShared((state) => !state.sources.length && !!state.access.loading);
  const written = rows.length > 0 || (ready && !awaitingAccounts);
  // A slow or unreachable account must never trip the native recovery watchdog.
  const waitingForList = host.kind === 'phone' && !written;
  const reveal = useLate(waitingForList) || !waitingForList;
  const painted = useRef(false);
  useEffect(() => {
    if (!reveal || painted.current) return;
    return afterPaint(() => {
      painted.current = true;
      host.send({ t: 'painted', what: host.last ? 'kept' : host.sources.length ? 'live' : 'start' });
    });
  }, [host, reveal]);
  useEffect(() => (written ? afterPaint(() => setPictures(true)) : undefined), [written]);

  return (
    <VoiceHost host={host}>
      <Pictures value={pictures}>
        <div className="app">
          <div className={isOver ? 'pane left behind' : 'pane left'}>
            <Home
              host={host}
              current={wide && !make.from ? openKey : undefined}
              create={make.create}
              open={open}
              devices={showsDevices ? () => host.send({ t: 'page', page: { name: 'connections' } }) : undefined}
            />
          </div>
          {(wide || isOver || shown) && (
            <div className={!wide && !isOver ? 'pane right leaving' : starts ? 'pane right starts' : 'pane right'}>
              <DetailPane value>
                {make.from ? (
                  <Create host={host} from={make.from} close={make.close} open={created} />
                ) : shown ? (
                  <Conversation host={host} key={shown.key} row={shown} back={wide ? undefined : back} />
                ) : isOver && openKey !== undefined ? (
                  <Reading of={openKey} back={back} />
                ) : (
                  <div className="empty">
                    {compact && openKey === undefined && <Icon name="chat" size={42} />}
                    <p>{t(openKey === undefined ? 'home.pickOne' : 'home.reading')}</p>
                  </div>
                )}
              </DetailPane>
            </div>
          )}
          {free.sheet}
          <Toast />
        </div>
      </Pictures>
    </VoiceHost>
  );
}
