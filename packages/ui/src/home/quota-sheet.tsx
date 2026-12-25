import { low, type Quota } from '@clawket/inbox';
import { useEffect } from 'react';
import { moment, say, t, times } from '../i18n/t';
import { AgentPicture } from '../parts/agent-picture';
import { Sheet } from '../parts/sheet';
import { useSources, useStore } from '../store/hooks';
import { leftOf } from './quota-line';
import type { Account } from './quotas';

function Limit({ limit }: { limit: Quota }) {
  const { label, left, resets } = limit;
  return (
    <div className={low(limit) ? 'limit low' : 'limit'}>
      <span>{say(label)}</span>
      <span>
        {leftOf(limit)}
        {resets !== undefined && <> · <b>{t('limits.back', { time: times.until(resets) })}</b></>}
      </span>
      <i><i style={{ width: `${left}%` }} /></i>
    </div>
  );
}

/** Every limit of every account, and when it starts over. Asked anew when it opens. */
export function QuotaSheet({ accounts, close }: { accounts: readonly Account[]; close: () => void }) {
  const store = useStore();
  const sources = useSources();
  useEffect(() => {
    // What was known stays where one does not answer.
    for (const { host, id, phase } of sources) if (phase === 'live' && host?.can.quota) store.ask(id, 'quota', {}).catch(() => undefined);
    // Once for each opening.
  }, []);
  return (
    <Sheet title={t('limits.title')} close={close}>
      {() => (
        <div className="sheetBody">
          <ul className="card">
            {accounts.map(({ agent, computer, heard, key, name, quota }) => (
              <li className="account" key={key}>
                <AgentPicture agent={agent} name={say(name)} size={34} />
                <div>
                  <b>
                    <bdi>{say(name)}</bdi>
                    {computer && <> · <bdi>{computer}</bdi></>}
                  </b>
                  {quota.map((limit) => <Limit key={limit.id} limit={limit} />)}
                  {quota.some(({ asOf }) => asOf !== undefined)
                    ? <small>{t('limits.asOfReply')}</small>
                    : heard !== undefined && <small>{t('parts.asOf', { time: moment(heard) })}</small>}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Sheet>
  );
}
