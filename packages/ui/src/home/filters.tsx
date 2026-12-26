import { type AgentId, agentFace, low, type Quota } from '@clawket/inbox';
import { type KeyboardEvent, useState } from 'react';
import { say, t } from '../i18n/t';
import { useCompactList } from '../layout';
import { direction } from '../look';
import { type AgentLook, Faces } from '../parts/agent-picture';
import { Icon } from '../parts/icons';
import { Menu, type Spot } from '../parts/menu';
import { Thumb } from '../parts/thumb';
import type { SeatRow } from '../store/state';
import type { Tab } from './list';
import { leftOf } from './quota-line';
import { type Account, leastOf } from './quotas';

/** A longer name leaves no room for the tabs on a phone. */
const LONG = 6;

function AgentFilter({ agents, chosen, least, choose }: {
  agents: readonly AgentLook[];
  chosen?: AgentId;
  least: (agent: AgentId) => Quota | undefined;
  choose: (agent?: AgentId) => void;
}) {
  const [at, setAt] = useState<Spot>();
  const compact = useCompactList();
  const only = agents.find(({ agent }) => agent === chosen);
  const mood = ['who', only && 'set', only && only.name.length > LONG && 'long'].filter(Boolean).join(' ');
  const entryOf = (look: AgentLook) => {
    const limit = least(look.agent);
    return {
      name: look.name, agents: [look], on: look.agent === chosen, act: () => choose(look.agent),
      ...(limit && { tail: leftOf(limit), warn: low(limit) }),
    };
  };
  return (
    <>
      <button
        className={mood}
        aria-haspopup="menu"
        aria-expanded={at !== undefined}
        aria-label={only ? t('home.onlyAgent', { agent: only.name }) : t('home.whichAgent')}
        title={t('home.whichAgent')}
        onClick={({ currentTarget }) => {
          const { bottom, left, right } = currentTarget.getBoundingClientRect();
          setAt({ x: direction() < 0 ? left : right, y: bottom + 4, end: true });
        }}
      >
        {compact && !only ? <Icon name="filter" /> : <Faces agents={only ? [only] : agents} />}
        {only && <b>{only.name}</b>}
      </button>
      {at && (
        <Menu
          at={at}
          label={t('home.whichAgent')}
          close={() => setAt(undefined)}
          entries={[{ name: t('home.allAgents'), agents, on: chosen === undefined, act: () => choose() }, ...agents.map(entryOf)]}
        />
      )}
    </>
  );
}

const lookOf = (agent: AgentId, seats: readonly SeatRow[]): AgentLook =>
  ({ agent, name: say(seats.find(({ seat }) => seat.id === agent)?.seat.name ?? agentFace(agent).name) });

/** Which conversations: the ones that wait, the ones that run or all of them, and of which Agent. */
export function Filters({ tab, counts, choose, agents, seats, agent, chooseAgent, accounts, search }: {
  tab: Tab;
  /** With what else is chosen. */
  counts: { mine: number; working: number };
  choose: (tab: Tab) => void;
  agents: readonly AgentId[];
  seats: readonly SeatRow[];
  agent?: AgentId;
  chooseAgent: (agent?: AgentId) => void;
  accounts: readonly Account[];
  search: () => void;
}) {
  const tabs = [
    ['mine', t('home.tabMine'), counts.mine],
    ['working', t('home.tabWorking'), counts.working],
    ['all', t('home.tabAll'), 0],
  ] as const;
  const step = (event: KeyboardEvent<HTMLElement>) => {
    const by = { ArrowRight: direction(), ArrowLeft: -direction() }[event.key];
    if (!by) return;
    const next = tabs[(tabs.findIndex(([name]) => name === tab) + by + tabs.length) % tabs.length]![0];
    choose(next);
    event.currentTarget.querySelector<HTMLElement>(`[data-tab=${next}]`)?.focus();
  };
  return (
    <div className="tabs">
      <div role="tablist" aria-label={t('home.whichOnes')} onKeyDown={step}>
        <Thumb on={tab} />
        {tabs.map(([name, label, count]) => (
          <button key={name} role="tab" data-tab={name} aria-selected={tab === name} onClick={() => choose(name)}>
            {label}
            {count > 0 && <small>{count}</small>}
          </button>
        ))}
      </div>
      {agents.length > 0 && (
        <AgentFilter agents={agents.map((one) => lookOf(one, seats))} chosen={agent} least={(one) => leastOf(accounts, one)} choose={chooseAgent} />
      )}
      <button className="ib" aria-label={t('home.searchChats')} title={t('home.searchChats')} onClick={search}><Icon name="search" /></button>
    </div>
  );
}
