import type { Pr, Said, Turn } from '@clawket/inbox';
import { memo } from 'react';
import { InReply } from '../files/context';
import { Files } from '../files/files';
import { dayHeading, say, t, times } from '../i18n/t';
import { Icon } from '../parts/icons';
import { Address, Words } from '../words/words';
import { Receipt } from './work-record';

const STATUS = {
  draft: 'files.prDraft', open: 'files.prOpen', merged: 'files.prMerged', closed: 'files.prClosed', failed: 'files.prFailed',
} as const;

function Links({ list }: { list: Pr[] }) {
  return list.map(({ id, url, title, state }) => (
    <div key={id} className="prLink">
      <Address url={url}><bdi>{title}</bdi></Address>
      {Object.hasOwn(STATUS, state) && <small>{t(STATUS[state])}</small>}
    </div>
  ));
}

function Reply({ line }: { line: Said }) {
  return (
    <div className={line.failed ? 'reply failed' : 'reply'} data-reply={line.id}>
      {line.text && <InReply value={line.links}><Words text={line.text} /></InReply>}
      {line.failed && <p dir="auto">{line.failed === true ? t('conv.stepFailed') : say(line.failed)}</p>}
      <Files files={line.files} />
    </div>
  );
}

/** One complete round, which is also the unit of the reader's window. */
export const TurnView = memo(function TurnView({ turn, timed, busy, enabled }: {
  turn: Turn; timed: boolean; busy: boolean; language: string; enabled: boolean;
}) {
  const { me, reply, note, work } = turn;
  const end = reply.at(-1)?.at;
  const changes = new Map(reply.flatMap(({ prs }) => prs ?? []).map((pr) => [pr.id, pr]));
  const canCopy = reply.some(({ text }) => text);
  return (
    <article className="turn" data-turn={turn.id} tabIndex={-1}>
      {timed && me?.at !== undefined && <div className="time">{dayHeading(me.at)} {times.clock(me.at)}</div>}
      {me && (
        <div className={me.from ? 'me guest' : 'me'}>
          {me.from && <small dir="auto">{say(me.from)}</small>}
          <Files files={me.files} />
          {me.text && <div className="bubble" dir="auto" tabIndex={enabled ? 0 : undefined}>{me.text}</div>}
          {me.wait && <small className="note">{t('conv.queued')}</small>}
        </div>
      )}
      {(reply.length > 0 || note || (!busy && work)) && (
        <div className="them">
          {reply.map((line) => <Reply key={line.id} line={line} />)}
          <Links list={[...changes.values()]} />
          {!busy && (end !== undefined || work || canCopy) && (
            <div className="after">
              {end !== undefined && <time>{times.clock(end)}</time>}
              {work && <Receipt work={work} />}
              {enabled && canCopy && (
                <button className="ib" data-options aria-label={t('parts.more')} title={t('parts.more')} aria-haspopup="dialog">
                  <Icon name="more" size={18} />
                </button>
              )}
            </div>
          )}
          {note && <p dir="auto" className="note">{say(note)}</p>}
        </div>
      )}
    </article>
  );
});
