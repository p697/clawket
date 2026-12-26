import { useState } from 'react';
import { say, t } from '../i18n/t';
import { AgentPicture } from '../parts/agent-picture';
import { Icon } from '../parts/icons';
import { Sheet } from '../parts/sheet';
import { Tile } from '../parts/tile';
import { type Recipient, which } from './recipients';

function Avatar({ who }: { who: Recipient }) {
  const { member, seat, name, source, online } = who;
  return member ? <Tile size={34} name={name} source={source.source} icon={member.icon} live={online} />
    : <AgentPicture agent={seat.id} name={name} size={34} />;
}

export function People({ all, now, choose }: { all: Recipient[]; now?: Recipient; choose(who: Recipient): void }) {
  const [show, set] = useState(false);
  const [query, write] = useState('');
  const few = all.filter((one) => one.online).slice(0, 5);
  if (now && !few.includes(now)) few.splice(4, 1, now);
  const matches = all.filter((one) => [one.name, one.owner, say(one.seat.name)].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
  const offline = matches.filter((one) => !one.online);
  const button = (who: Recipient, short: boolean, leave?: () => void) => {
    const { name, token, locked, source, online } = who;
    const sub = online ? which(who, all)
      : source.phase === 'live' ? say(who.seat.note) : t('home.away', { name: who.owner });
    return (
      <button key={token} className={short ? 'pickOne' : 'choiceRow'} data-recipient={token} aria-pressed={now === who}
        disabled={!online} onClick={() => { if (!locked) leave?.(); choose(who); }}>
        <Avatar who={who} />
        <span><b dir="auto">{name}</b>{sub && <small dir="auto">{sub}</small>}</span>
        {locked ? <Icon name="lock" size={15} /> : !short && now === who && <Icon name="check" size={18} />}
      </button>
    );
  };
  return (
    <div className="people">
      {now && (
        <button className="currentRecipient choiceRow" aria-haspopup="dialog" aria-expanded={show} onClick={() => set(true)}>
          <Avatar who={now} />
          <span><b dir="auto">{now.name}</b><small dir="auto">{which(now, all) || now.owner}</small></span>
          <Icon name="fold" />
        </button>
      )}
      <div className="peopleTop">
        <h3>{t('who.title')}</h3>
        {all.length > few.length && <button className="pill" onClick={() => set(true)}>{t('parts.more')}</button>}
      </div>
      <div className="few">{few.map((who) => button(who, true))}</div>
      {show && (
        <Sheet title={t('who.title')} close={() => { set(false); write(''); }}>
          {(leave) => (
            <div className="sheetBody choices">
              <input type="search" placeholder={t('who.search')} aria-label={t('who.search')} dir="auto"
                value={query} onChange={(e) => write(e.target.value)} />
              {matches.filter((one) => one.online).map((who) => button(who, false, leave))}
              {!!offline.length && <p className="help">{t('who.offline', { count: offline.length })}</p>}
              {offline.map((who) => button(who, false))}
              {!matches.length && <p className="help">{t('parts.notFound', { text: query })}</p>}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}
