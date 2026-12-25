import type { Turn } from '@clawket/inbox';
import { dayHeading, say, times } from '../i18n/t';

/** One thing you said and what came back. `timed` puts the time above it. */
export function TurnView({ turn, timed, busy }: { turn: Turn; timed: boolean; busy: boolean }) {
  const { me, reply, note } = turn;
  const end = reply.at(-1)?.at;
  return (
    <article className="turn">
      {timed && me?.at !== undefined && <div className="time">{dayHeading(me.at)} {times.clock(me.at)}</div>}
      {me && (
        <div className={me.from ? 'me guest' : 'me'}>
          {me.from && <small dir="auto">{say(me.from)}</small>}
          {me.text && <div className="bubble" dir="auto">{me.text}</div>}
        </div>
      )}
      {(reply.length > 0 || note) && (
        <div className="them">
          {reply.map(({ id, text, failed }) => text && (
            <div key={id} className={failed ? 'words failed' : 'words'} dir="auto">{text}</div>
          ))}
          {!busy && end !== undefined && (
            <div className="after">
              <time>{times.clock(end)}</time>
            </div>
          )}
          {note && <p className="note">{say(note)}</p>}
        </div>
      )}
    </article>
  );
}
