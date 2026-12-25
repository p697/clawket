import { moment, say, t } from '../i18n/t';
import type { SourceView } from '../store/sources';
import { waitedAt, whyAway } from './away';

/**
 * One quiet line for all that is missing. `choose`: it also says how much waited there, and a tap shows that.
 * `heardAt`: rows from there stand among newer ones, and are from that time.
 */
export function OfflineLine({ away, heardAt, isChosen, choose }: {
  away: readonly SourceView[];
  heardAt?: number;
  isChosen?: boolean;
  choose?: () => void;
}) {
  const [first, ...others] = away;
  if (!first) return null;
  // It may still come back by itself, and until then its rows stay where they are.
  const isTrying = away.every(({ phase }) => phase === 'starting');
  const name = first.host?.name ?? t('home.unnamed');
  const who = others.length ? t('who.offline', { count: away.length }) : isTrying ? say(whyAway({ ...first, why: undefined }, true)) : t('home.away', { name });
  const text = heardAt === undefined ? who : `${who} · ${t('parts.asOf', { time: moment(heardAt) })}`;
  const waited = away.flatMap(waitedAt).length;
  if (!waited || !choose) return <p className="offline" role="status">{text}</p>;
  return (
    <button className="offline" aria-pressed={isChosen} onClick={choose}>
      {text}
      {` · ${waited}`}
    </button>
  );
}
