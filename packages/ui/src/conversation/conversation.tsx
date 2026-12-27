import { type Conv, THREAD_TIME_GAP_MS, type Turn, type UiHost } from '@clawket/inbox';
import { useEffect, useMemo, useRef, useState } from 'react';
import { GalleryHost } from '../files/gallery';
import { Composer } from '../composer/composer';
import { ConversationMenu } from '../home/row-menu';
import { moment, say, t } from '../i18n/t';
import { caption } from '../parts/caption';
import { Face } from '../parts/face';
import { Icon } from '../parts/icons';
import { useConv, useShared, useSource, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { whyOf } from '../store/outbox';
import { Words } from '../words/words';
import { AskCard } from './ask-card';
import { ChatHost } from './context';
import { Export } from './export';
import { Find } from './find';
import { useMessageMenu } from './message-menu';
import { hasOutline, Outline } from './outline';
import { Pending } from './pending';
import { TurnView } from './turn';
import { useAnchor } from './use-anchor';
import { Wallpaper } from './wallpaper';
import { Activity } from './work-record';

/** A time stands above a turn that begins after a pause, the first one included. */
function afterPause(turns: readonly Turn[], index: number): boolean {
  const at = turns[index].me?.at;
  const before = turns[index - 1];
  const last = before?.reply.at(-1)?.at ?? before?.me?.at;
  return at !== undefined && (last === undefined || at - last >= THREAD_TIME_GAP_MS);
}

/** Even when the cache belongs to a previous subscription, only these two messages may be drawn. */
function preview({ turns, live }: Conv): Turn[] {
  const result: Turn[] = [];
  let left = live?.text ? 1 : 2;
  for (let i = turns.length - 1; i >= 0 && left; i--) {
    const { id, reply, me } = turns[i];
    const last = reply.slice(-left).map(({ id, text, at }) => ({ id, text, at }));
    left -= last.length;
    const include = left > 0 && me;
    if (include) left--;
    if (last.length || include) result.unshift({ id, reply: last, ...(include && { me: { text: include.text, at: include.at } }) });
  }
  return result;
}

export function Conversation({ row, back, host }: { row: Row; back?: () => void; host: UiHost }) {
  const { key, item, agentName, level, source } = row;
  const { place, via, opens } = item;
  const title = say(item.title);
  const detail = caption(title, place.kind === 'none' ? [agentName] : [place.name, via?.name ?? agentName]);
  const store = useStore();
  const known = useConv(key);
  const view = useSource(key);
  const connected = view?.phase === 'live';
  const loading = useShared((s) => !!s.access.loading);
  const error = useShared((s) => s.errors[key]);
  const current = useShared((s) => s.openKey === key);
  const conv = loading || level === 'locked' ? undefined : known;
  const full = level === 'open' && !loading;
  const fresh = current && full && connected && !!conv && !conv.old && !conv.gone;
  const ready = fresh && !!row.me?.write;
  const turns = useMemo(() => !conv ? [] : full ? conv.turns : preview(conv), [full, conv]);
  const messages = useMessageMenu(host, row, turns, current && full, ready && conv.route.how !== 'no');
  const [older, setOlder] = useState(false);
  const [exporting, save] = useState(false);
  const [outline, showOutline] = useState(false);
  const chapters = current && full && hasOutline(turns);
  const canExport = fresh && !!row.host.can.conv && host.prefs.demo !== 'isolated' &&
    (host.kind !== 'phone' || host.can.save || host.can.share);
  const reading = [
    ...(chapters ? [{ name: t('conv.outline'), icon: 'outline' as const, act: () => showOutline(!outline) }] : []),
    ...(canExport ? [{ name: t('conv.export'), icon: 'document' as const, act: () => save(true) }] : []),
  ];
  const [find, setFind] = useState(false);
  const read = useRef<number>(undefined);
  const [active, setActive] = useState(true);
  const { box, inner, window, far, latest } = useAnchor(host, turns, () => {
    if (fresh && active && item.unread && conv.item.at >= item.at && read.current !== item.at && !document.hidden) {
      read.current = item.at;
      void store.mark(key, 'read', item.at);
    }
  });
  useEffect(() => host.on((message) => {
    if (message.t === 'active') setActive(message.on);
  }), [host]);
  useEffect(() => {
    if (!current || !full || !turns.length) return;
    const search = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.isComposing && !document.querySelector('[aria-modal=true]')) {
        e.preventDefault();
        setFind(true);
      }
    };
    addEventListener('keydown', search);
    return () => removeEventListener('keydown', search);
  }, [current, full, turns.length]);
  const earlier = async () => {
    if (older || !fresh) return;
    setOlder(true);
    try {
      await store.older(key);
    } catch (error) {
      store.toast(whyOf(error));
    } finally {
      setOlder(false);
    }
  };
  const open = async () => {
    const result = await store.act(source.id, 'official', { key });
    if (result) store.toast(t('conv.openedOn', { name: row.host.name, app: say(result.app) }));
  };
  const live = conv?.live;
  const activeRun = !!live && !conv?.ended;
  const waiting = !!conv?.asks.length;
  const work = turns.at(-1)?.work;
  const busy = activeRun || (fresh && waiting && !!work);
  return (
    <ChatHost value={host}>
      <GalleryHost row={row} ready={fresh} far={view?.way === 'far'}>
        <section className="conv">
          <Wallpaper />
          <header className="top">
            {back && (
              <button className="ib" data-back aria-label={t('parts.back')} onClick={back}><Icon name="back" size={22} /></button>
            )}
            <Face row={row} size={34} bare busy={item.state === 'run' && !waiting} />
            <div className="ttl">
              <h2 dir="auto">{title}</h2>
              {detail && <p>{detail}</p>}
            </div>
            {ready && opens && row.host.can.official && (
              <button className="ib" aria-label={t('conv.replyIn', { app: say(opens) })} onClick={open}><Icon name="open" /></button>
            )}
            {full && turns.length > 0 && (
              <button className="ib" aria-label={t('conv.find')} onClick={() => setFind(true)}><Icon name="search" /></button>
            )}
            <ConversationMenu row={row} host={host} reading={reading} manage={ready} />
          </header>
          <div className="scroll" ref={box}>
            <div className="inner" ref={inner} {...messages.input}>
              {!conv && <p className="notice">{error ? say(error) : t(connected ? 'home.reading' : 'conv.notStored')}</p>}
              {fresh && conv.cursor && (
                <button className="pill earlier" disabled={older} onClick={earlier}>{t(older ? 'home.reading' : 'conv.earlier')}</button>
              )}
              {window.chunks.map((chunk, index) => {
                const show = window.show(index);
                return (
                  <div key={chunk.id} className="turnGroup" data-group={chunk.id} style={show ? undefined : { height: window.estimate(chunk) }}>
                    {show && chunk.turns.map((turn, i) => (
                      <TurnView key={turn.id} enabled={full} turn={turn} timed={afterPause(turns, chunk.from + i)} language={host.language}
                        busy={busy && chunk.from + i === turns.length - 1} />
                    ))}
                  </div>
                );
              })}
              {fresh && busy
                ? <Activity live={live} work={work} waiting={waiting} />
                : live?.text && <div className="them"><Words text={live.text} live={activeRun} /></div>}
              {full && conv && <>
                {conv.asks.map((ask) => <AskCard key={ask.id} ask={ask} row={row} ready={ready} />)}
                <Pending row={row} conv={conv} ready={ready} />
                {conv.gone ? <p className="notice">{say({ say: 'route.gone' })}</p>
                  : conv.old && <p className="notice">{t(connected ? 'conv.fetching' : 'parts.asOf', { time: moment(conv.asOf) })}</p>}
              </>}
              {level === 'preview' && !loading && (
                <div className="notice">
                  <p>{t('conv.previewOnly')}</p>
                  <button className="pill" onClick={() => void host.ask({ t: 'pro', feature: 'conversation', key }).catch(() => {})}>
                    {t('conv.seePro')}
                  </button>
                </div>
              )}
            </div>
          </div>
          {far && <div className="latest"><button className="ib" aria-label={t('conv.latest')} onClick={latest}><Icon name="down" /></button></div>}
          {full && conv && <Composer row={row} conv={conv} ready={ready} latest={latest} />}
          {messages.menu}
          {current && full && exporting && <Export row={row} close={() => save(false)} />}
          {full && find && <Find turns={turns} aim={window.aim} close={() => setFind(false)} more={fresh && !!conv.cursor}
            room={key} source={fresh && row.host.can.find ? source.id : undefined} />}
        </section>
        {chapters && outline && <Outline agent={say(agentName)} turns={turns} aim={window.aim} close={() => showOutline(false)} />}
      </GalleryHost>
    </ChatHost>
  );
}
