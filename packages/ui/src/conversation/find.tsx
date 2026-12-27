import {
  chatMatchPosition, MAX_CHAT_MATCHES, MAX_CHAT_QUERY_LENGTH, type Result, stepChatMatch, type Turn,
} from '@clawket/inbox';
import { useEffect, useMemo, useRef, useState } from 'react';
import { say, t } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';
import { earlierMatches, localMatches, type Match, sameResult } from './matches';

interface Props {
  turns: Turn[];
  source?: string;
  room: string;
  more: boolean;
  aim(id: string, hit?: Match): void;
  close(): void;
}

/** Local hits appear immediately. A search never reads a page of history until the user asks for a result on it. */
export function Find({ turns, room, source, more, aim, close }: Props) {
  const store = useStore();
  const [text, write] = useState('');
  const [limit, expand] = useState(50);
  const [index, select] = useState(0);
  const [remote, show] = useState<Result<'find'>>();
  const [cursor, page] = useState<string>();
  const [failure, fail] = useState('');
  const [busy, wait] = useState(false);
  const [seeking, seek] = useState<Match>();
  const body = useRef<HTMLDivElement>(null);
  const term = text.trim();
  const local = useMemo(() => localMatches(turns, term), [turns, term]);
  const unseen = useMemo(() => term && source && remote
    ? earlierMatches(remote.hits, room, term, local) : [], [term, source, room, local, remote]);
  const hits = [...local, ...unseen].slice(0, MAX_CHAT_MATCHES);
  const at = Math.min(index, hits.length - 1);
  const count = hits.length;
  const hasMore = !!remote?.cursor || count === MAX_CHAT_MATCHES;
  useEffect(() => {
    if (!term || !source) return;
    let gone = false;
    wait(true);
    const timer = setTimeout(() => {
      void store.ask(source, 'find', { text: term, key: room, cursor }).then(
        (result) => {
          if (!gone) show((older) => cursor && older
            ? { ...result, hits: [...older.hits, ...result.hits].slice(0, MAX_CHAT_MATCHES) } : result);
        },
        (error) => { if (!gone) fail(say(whyOf(error))); },
      ).finally(() => { if (!gone) wait(false); });
    }, cursor ? 0 : 230);
    return () => { gone = true; clearTimeout(timer); };
  }, [term, source, room, cursor, store]);
  useEffect(() => {
    const current = body.current?.querySelector<HTMLElement>('[aria-current=true]');
    current?.scrollIntoView({ block: 'nearest' });
  }, [at, term]);
  useEffect(() => {
    if (!seeking || !source) return;
    const here = local.find((one) => sameResult(one, seeking));
    if (here?.id) {
      aim(here.id, here);
      close();
    } else if (more) {
      let gone = false;
      void store.older(room).catch((error) => {
        if (gone) return;
        seek(undefined);
        fail(say(whyOf(error)));
      });
      return () => { gone = true; };
    } else {
      seek(undefined);
      fail(t('parts.notFound', { text }));
    }
  }, [source, local, room, more, seeking, store]);
  const step = (direction: 1 | -1) => {
    const next = stepChatMatch(at, direction, count);
    if (next < 0) return;
    if (next >= limit) expand(next + 1);
    select(next);
  };
  const change = (word: string) => {
    write(word);
    if (word.trim() === term) return;
    show(undefined);
    seek(undefined);
    fail('');
    wait(false);
    page(undefined);
    expand(50);
    select(0);
  };
  const loading = !!source && (busy || !!seeking);
  const choose = (next: number, leave: () => void) => {
    if (next < 0 || seeking) return;
    const hit = hits[next];
    if (next < local.length && hit.id) {
      leave();
      aim(hit.id, hit);
    } else if (more) seek(hit);
  };
  return (
    <Sheet title={t('conv.find')} close={close}>
      {(leave) => (
        <div className="sheetBody finder" ref={body}>
          <div className="findInput">
            <input dir="auto" type="search" aria-label={t('conv.find')} placeholder={t('parts.search')}
              autoComplete="off" autoCorrect="off" spellCheck={false} maxLength={MAX_CHAT_QUERY_LENGTH}
              value={text} onChange={(e) => change(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === 'Enter') { e.preventDefault(); choose(at, leave); }
                if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); step(e.key === 'ArrowUp' ? 1 : -1); }
              }} />
            {!!term && count > 0 && (
              <div className="findStep">
                <span dir="ltr" aria-live="polite">{chatMatchPosition(at, count, hasMore)}</span>
                <button className="ib" disabled={count < 2} aria-label={t('conv.earlierMatch')} onClick={() => step(1)}><Icon name="down" size={17} /></button>
                <button className="ib" disabled={count < 2} aria-label={t('conv.laterMatch')} onClick={() => step(-1)}><Icon name="down" size={17} /></button>
              </div>
            )}
          </div>
          {loading && <p role="status">{t(seeking ? 'home.reading' : 'home.searching')}</p>}
          {failure && <p role="alert">{failure}</p>}
          {!count && !loading && !failure && <p>{t('parts.notFound', { text })}</p>}
          {hits.slice(0, limit).map(({ id, line }, n) => (
            <button key={`${id}/${n}`} dir="auto" aria-current={term && at === n ? true : undefined}
              data-result disabled={!!seeking || (n >= local.length && !more)} onClick={() => choose(n, leave)}>
              {line.before}{line.hit && <mark>{line.hit}</mark>}{line.after}
            </button>
          ))}
          {count > limit ? <button className="pill" onClick={() => expand(limit + 50)}>{t('parts.more')}</button>
            : remote?.cursor && count < MAX_CHAT_MATCHES && <button className="pill" disabled={loading}
              onClick={() => page(remote.cursor)}>{t('parts.more')}</button>}
        </div>
      )}
    </Sheet>
  );
}
