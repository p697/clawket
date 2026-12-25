import { type Conv, THREAD_TIME_GAP_MS, type Turn } from '@clawket/inbox';
import { useLayoutEffect, useRef } from 'react';
import { say, t } from '../i18n/t';
import { Eyes } from '../parts/eyes';
import { Face } from '../parts/face';
import { Icon } from '../parts/icons';
import type { Row } from '../store/store';
import { TurnView } from './turn';

/** A time stands above a turn that begins after a pause, the first one included. */
function afterPause(turns: readonly Turn[], index: number): boolean {
  const at = turns[index]!.me?.at;
  const before = turns[index - 1];
  const last = before?.reply.at(-1)?.at ?? before?.me?.at;
  return at !== undefined && (last === undefined || at - last >= THREAD_TIME_GAP_MS);
}

export function Conversation({ row, conv, back }: {
  row: Row;
  /** Absent until it has been read. */
  conv?: Conv;
  /** Absent when the list is beside it. */
  back?: () => void;
}) {
  const { item, agentName } = row;
  const { place, via } = item;
  const box = useRef<HTMLDivElement>(null);
  const live = conv?.live;
  useLayoutEffect(() => {
    // The newest is what you came for.
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [conv?.key]);
  return (
    <section className="conv">
      <header className="top">
        {back && (
          <button className="ib" aria-label={t('parts.back')} onClick={back}>
            <Icon name="back" size={22} />
          </button>
        )}
        <Face row={row} size={34} bare busy={item.state === 'run'} />
        <div className="ttl">
          <h2 dir="auto">{say(item.title)}</h2>
          <p>
            {place.kind !== 'none' && <><bdi>{place.name}</bdi>{' · '}</>}
            <bdi>{say(place.kind !== 'none' && via ? via.name : agentName)}</bdi>
          </p>
        </div>
      </header>
      <div className="scroll" ref={box}>
        <div className="inner">
          {conv?.turns.map((turn, index, turns) => (
            <TurnView key={turn.id} turn={turn} timed={afterPause(turns, index)} busy={!!live && index === turns.length - 1} />
          ))}
          {live && (
            <div className="them">
              {live.text && <div className="words" dir="auto">{live.text}</div>}
              <div className="doing" role="status">
                <Eyes writing={!!live.text} />
                <span className="step">{live.text ? t('conv.writing') : say(live.doing ?? { say: 'doing.thinking' })}</span>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
