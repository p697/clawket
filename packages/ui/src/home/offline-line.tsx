import { say, t } from '../i18n/t';
import type { SourceView } from '../store/sources';
import { waitedAt, whyAway } from './away';

/** One quiet line at the end of what waits: which computer is missing, and how much waited there. A tap shows that. */
export function OfflineLine({ away, isChosen, choose }: { away: readonly SourceView[]; isChosen: boolean; choose: () => void }) {
  const [first, ...others] = away;
  if (!first) return null;
  // It may still come back by itself, and until then its rows stay where they are.
  const isTrying = away.every(({ phase }) => phase === 'starting');
  const name = first.host?.name ?? t('home.unnamed');
  const text = others.length ? t('who.offline', { count: away.length }) : isTrying ? say(whyAway({ ...first, why: undefined }, true)) : t('home.away', { name });
  const waited = away.flatMap(waitedAt).length;
  if (!waited) return <p className="offline" role="status">{text}</p>;
  return (
    <button className="offline" aria-pressed={isChosen} onClick={choose}>
      {text}
      {` · ${waited}`}
    </button>
  );
}
