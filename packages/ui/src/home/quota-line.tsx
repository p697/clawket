import { type AgentId, low, type Quota } from '@clawket/inbox';
import { percent, say, t } from '../i18n/t';
import { AgentPicture } from '../parts/agent-picture';
import { Count } from '../parts/count';
import { type Account, leastOf } from './quotas';

const MOST = 2;

export const leftOf = ({ left }: Quota): string => (left ? t('limits.left', { left }) : t('limits.usedUp'));

/** One line under the title: the two products with the least left, those that run low first. */
export function QuotaLine({ accounts, open }: { accounts: readonly Account[]; open: () => void }) {
  const products = [...new Set(accounts.map(({ agent }) => agent))].flatMap((agent) => {
    const least = leastOf(accounts, agent);
    return least ? [{ agent, least, name: say(accounts.find((account) => account.agent === agent)!.name) }] : [];
  });
  if (!products.length) return null;
  const tightest: readonly AgentId[] = products.toSorted((a, b) => a.least.left - b.least.left).slice(0, MOST).map(({ agent }) => agent);
  // In their own order, or two numbers that are close would change places all the time.
  const shown = products.filter(({ agent }) => tightest.includes(agent)).toSorted((a, b) => Number(low(b.least)) - Number(low(a.least)));
  const more = products.length - shown.length;
  const spoken = [t('limits.title'), ...shown.map(({ least, name }) => `${name} ${leftOf(least)}`), more > 0 && t('limits.more', { count: more })];
  return (
    <button className="lefts" aria-haspopup="dialog" aria-label={spoken.filter(Boolean).join(', ')} onClick={open}>
      <em>{t('limits.remaining')}</em>
      {shown.map(({ agent, least, name }) => (
        <span key={agent} className={low(least) ? 'low' : undefined}>
          <AgentPicture agent={agent} name={name} size={16} />
          {least.left ? <Count n={least.left} text={percent(least.left)} /> : t('limits.usedUp')}
        </span>
      ))}
      {more > 0 && (
        <em className="rest">
          <i>{t('limits.more', { count: more })}</i>
          <i aria-hidden="true">{`+${more}`}</i>
        </em>
      )}
    </button>
  );
}
