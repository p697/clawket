import type { AgentId, UiHost } from '@clawket/inbox';
import { type KeyboardEvent, useDeferredValue, useEffect, useRef, useState } from 'react';
import { moment, say, spoken, t, times } from '../i18n/t';
import { closeTop, useLayers } from '../layers';
import { useCompactList } from '../layout';
import { direction, isCalm } from '../look';
import { Cat } from '../parts/cat';
import { Icon } from '../parts/icons';
import type { Spot } from '../parts/menu';
import { useCounts, useItems, useSeats, useShared, useSources, useStore } from '../store/hooks';
import type { Row } from '../store/merge';
import { awayOf, heardOf, isLive, isOld, waitedAt, whyNone } from './away';
import { Archive } from './archive';
import { DevicesButton } from './devices-button';
import { Empty } from './empty';
import { Filters } from './filters';
import { useFind, useSearches } from './find';
import { agentsOf, byDay, groupsOf, matches, onlyAssistants, sharedNames, type Tab } from './list';
import { List } from './list-view';
import { OfflineLine } from './offline-line';
import { useOlder } from './older';
import { ProjectButton, ProjectStrip } from './project-strip';
import { projectsOf } from './projects';
import { QuotaLine } from './quota-line';
import { QuotaSheet } from './quota-sheet';
import { accountsOf } from './quotas';
import { RenameSheet, RowMenu, useConfirmation } from './row-menu';
import { SearchBar, SearchEnd, SearchStart } from './search';
import { Title, useGlad, useNested, useOnline } from './title';
import { useLate } from './use-late';

const NOBODY: ReadonlySet<string> = new Set();

/** Until the user chooses one. It is settled once the lists were read, so that it never changes under a reader. */
function useFirstTab(savedOnly: boolean): Tab {
  const only = onlyAssistants(useSeats());
  const ready = useShared((state) => state.ready);
  const settled = useRef<Tab>(undefined);
  // A paused 3.x account has no ready seat and its cached conversations are never actionable.
  if (!settled.current && ready && (savedOnly || only !== undefined)) settled.current = savedOnly || only ? 'all' : 'mine';
  return settled.current ?? (savedOnly || only ? 'all' : 'mine');
}

export function Home({ host, current, open, create, devices }: {
  host: UiHost;
  /** Key of the conversation beside the list. */
  current?: string;
  open: (row: Row) => void;
  /** Leads to a new conversation. */
  create?: (agent?: AgentId, places?: ReadonlySet<string>) => void;
  devices?: () => void;
}) {
  const store = useStore();
  const rows = useItems();
  const counts = useCounts();
  const sources = useSources();
  const seats = useSeats();
  const online = useOnline(host);
  const older = useOlder();
  const { remember, forget, searches } = useSearches();
  const box = useRef<HTMLDivElement>(null);
  const [picked, setPicked] = useState<Tab>();
  const [projectId, setProjectId] = useState<string>();
  const [agentId, setAgentId] = useState<AgentId>();
  const [onlyAway, setOnlyAway] = useState(false);
  const [typed, setTyped] = useState<string>();
  const [menu, setMenu] = useState<{ row: Row; at: Spot }>();
  const [naming, setNaming] = useState<Row>();
  const [showsQuotas, setShowsQuotas] = useState(false);
  const nested = useNested(host);
  const layers = useLayers();
  const isCovered = layers.some(({ view }) => view === 'conv');
  /** A menu or a sheet is on top, and keys are its own. */
  const isHeld = layers.length > 0 && layers.at(-1)!.view === undefined;

  const words = useDeferredValue((typed ?? '').trim());
  const found = useFind(words);
  const change = useConfirmation(found.again);
  const now = Date.now();

  // What is there, and what is only remembered.
  const isUp = sources.some(isLive);
  // The phone already knows that a saved account is paused. Reserve the grace period for a lost connection.
  const cold = host.kind === 'phone' && sources.length > 0 && sources.every((view) => !view.wasLive);
  const saved = cold && sources.some(isOld);
  const isDown = useLate(!saved && sources.length > 0 && !isUp) || saved;
  const away = awayOf(sources);
  const isMissing = useLate(isUp && away.length > 0);
  const lost = away.filter(isOld);
  // The next time one is missing is another question.
  if (onlyAway && !isMissing) setOnlyAway(false);
  const remembered: ReadonlySet<string> = new Set(lost.flatMap(waitedAt));
  // A paused account may answer before the others. Show the saved rows while the first tab is undecided.
  const savedOnly = rows.length > 0 && remembered.size === 0 && (sources.every(isOld) || (cold && !counts.mine));
  const first = useFirstTab(savedOnly);
  const tab = picked ?? first;
  const checkingAccess = useShared((state) => state.access.loading);
  const isReading = !sources.length ? !!checkingAccess : sources.every(({ host: computer, phase }) => phase === 'starting' || (phase === 'live' && !computer?.ready));

  // What the user looks at.
  const projects = projectsOf(rows);
  const project = projects.length > 1 ? projects.find(({ id }) => id === projectId) : undefined;
  const agents = agentsOf(rows, seats);
  const agent = agents.find((one) => one === agentId);
  const fits = ({ item: { agent: own, place } }: Row) =>
    (!project || (place.kind !== 'none' && project.places.has(place.id))) && (!agent || own === agent);
  const inScope = rows.filter(fits);
  const compact = useCompactList();
  const isFiltered = project !== undefined || agent !== undefined;
  const pick = (next: Tab) => {
    setPicked(next);
    setOnlyAway(false);
  };
  const clear = () => {
    setProjectId(undefined);
    setAgentId(undefined);
  };
  const showsAway = tab === 'mine' && !words && onlyAway && isMissing && remembered.size > 0;
  const mine = inScope.filter(({ item }) => item.mine).length;
  const working = inScope.filter(({ item }) => item.state === 'run').length;
  const waited = { here: inScope.filter(({ key }) => remembered.has(key)).length, all: remembered.size };
  const loaded = words && !checkingAccess ? inScope.filter((row) => matches(row, words, say)) : [];
  const loadedKeys = found.rows.length ? new Set(loaded.map(row => row.key)) : undefined;
  const hits = found.rows.filter((hit) => fits(hit) && !loadedKeys?.has(hit.key));
  const groups = words
    ? byDay([...loaded, ...hits].toSorted((a, b) => b.item.at - a.item.at), times.dayName)
    : showsAway
      ? [{ kind: 'mine' as const, rows: inScope.filter(({ key }) => remembered.has(key)) }]
      : groupsOf(inScope, tab, { now, openKey: current, waited: isUp ? NOBODY : remembered, dayOf: times.dayName });
  const isEmpty = groups.every((group) => !group.rows.length);
  const startsSearch = typed !== undefined && !words && (searches.length > 0 || host.can.favorites);

  // How old it is, is said once for the list, and a row only names its computer. Where other rows are newer the line
  // also says who is meant.
  const heardAt = isDown && sources.every(isOld) ? heardOf(sources) : showsAway ? heardOf(lost) : undefined;
  const isMixed = tab === 'all' && !words && isMissing && lost.length > 0;
  const names = sharedNames(rows);
  const old = new Set(sources.filter(isOld).map(({ id }) => id));
  const accounts = accountsOf(seats, now);
  const glad = useGlad(counts.mine, sources.flatMap(waitedAt).length, isUp && !remembered.size);

  const search = () => {
    if (isCovered) closeTop();
    setTyped((had) => had ?? '');
  };
  const enter = (row: Row) => {
    remember(words);
    open(row);
  };
  const latest = useRef({ search, isCovered, isHeld });
  latest.current = { search, isCovered, isHeld };
  useEffect(() => {
    const press = (event: globalThis.KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'k') return;
      event.preventDefault();
      if (!latest.current.isHeld) latest.current.search();
    };
    addEventListener('keydown', press);
    const off = host.on((message) => {
      if (message.t === 'top' && !latest.current.isCovered) box.current?.scrollTo({ top: 0, behavior: isCalm() ? 'auto' : 'smooth' });
    });
    return () => {
      removeEventListener('keydown', press);
      off();
    };
  }, [host]);

  const actions = {
    language: spoken, tab: words ? undefined : tab, open: enter,
    isTold: ({ item: { place }, source }: Row) =>
      sources.length > 1 && (old.has(source.id) || (place.kind !== 'none' && names.has(place.name))),
    menu: (row: Row, at: Spot) => setMenu({ row, at }),
    held: () => host.send({ t: 'haptic', kind: 'tap' }),
    mark: (row: Row, what: 'put' | 'read') => void store.mark(row.key, what, row.item.at).then(found.again),
  };
  /** Up and down go from row to row, and along the line to the menu of a row. */
  const step = (event: KeyboardEvent) => {
    const list = [...box.current!.querySelectorAll<HTMLElement>('.rowBox[data-id] > .row')];
    const at = list.indexOf(document.activeElement as HTMLElement);
    const by = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (by && list.length) {
      event.preventDefault();
      list[Math.max(0, Math.min(list.length - 1, at < 0 ? 0 : at + by))]!.focus();
    } else if (at >= 0 && event.key === (direction() > 0 ? 'ArrowRight' : 'ArrowLeft')) {
      event.preventDefault();
      const key = list[at]!.dataset.key;
      const row = groups.flatMap((group) => group.rows).find((one) => one.key === key);
      const { bottom, left, right } = list[at]!.getBoundingClientRect();
      if (row) setMenu({ row, at: { x: (left + right) / 2, y: bottom - 20 } });
    }
  };
  const fresh = ({ key, ...row }: Row): Row => rows.find((one) => one.key === key) ?? { key, ...row };

  return (
    <section className="home" onKeyDown={step}>
      <header className="top">
        {nested ? (
          <button className="ib leave" aria-label={t('parts.back')} title={t('parts.back')} onClick={() => host.send({ t: 'leave' })}><Icon name="back" size={24} /></button>
        ) : <Cat looks={counts.working > 0} asleep={isDown} glad={glad} />}
        <div className="heads">
          <Title mine={compact && isFiltered ? mine : counts.mine} away={isDown ? whyNone(sources, online) : isReading && !counts.mine ? t('start.reading') : undefined} />
          <QuotaLine accounts={accounts} open={() => setShowsQuotas(true)} />
        </div>
        {projects.length > 1 && <ProjectButton projects={projects} chosen={project?.id} choose={setProjectId} />}
        {sources.some(({ host: computer, me }) => me?.write && computer?.can.create) && (
          <button data-create className="ib" aria-label={t('home.newChat')} title={t('home.newChat')} disabled={!create} onClick={() => create?.(agent, project?.places)}><Icon name="plus" size={22} /></button>
        )}
        <DevicesButton host={host} devices={devices} nested={nested} />
      </header>
      {projects.length > 1 && (!compact || project) && <ProjectStrip compact={compact} projects={projects} chosen={project?.id} choose={setProjectId} />}
      {typed === undefined ? (
        <Filters
          tab={tab} counts={{ mine: compact ? 0 : mine, working }} choose={pick}
          agents={agents} seats={seats} agent={agent} chooseAgent={setAgentId} accounts={accounts} search={search}
        />
      ) : (
        <SearchBar
          words={typed} change={setTyped} close={() => setTyped(undefined)}
          enter={() => {
            const [best] = groups.flatMap((group) => group.rows);
            if (words && best) enter(best);
          }}
        />
      )}
      <List
        box={box}
        scope={[tab, project?.id, agent, words, showsAway, startsSearch].join(' ')}
        groups={startsSearch ? [] : groups}
        current={current}
        actions={actions}
        older={tab === 'all' && !words ? older.load : undefined}
        before={startsSearch ? (
          <SearchStart searches={searches} choose={setTyped} clear={forget} favorites={host.can.favorites ? () => host.send({ t: 'page', page: { name: 'favorites' } }) : undefined} />
        ) : isMixed ? <OfflineLine away={lost} heardAt={heardOf(lost)} />
          : heardAt !== undefined && !isEmpty && <p className="offline">{t('parts.asOf', { time: moment(heardAt) })}</p>}
      >
        {isEmpty && !startsSearch && (
          <Empty
            words={words} tab={tab} isUp={isUp} isReading={isReading} isWaiting={found.waiting > 0} isFiltered={isFiltered}
            saved={inScope.length} showAll={() => pick('all')}
            mine={counts.mine} waited={waited} working={{ here: working, all: counts.working }} clear={clear} showWorking={() => pick('working')}
          />
        )}
        {words !== '' && <SearchEnd found={found} />}
        {tab !== 'all' && !words && !startsSearch && isMissing && (
          <OfflineLine away={away} isChosen={showsAway} choose={tab === 'mine' ? () => setOnlyAway(!showsAway) : undefined} />
        )}
        {tab === 'all' && !words && !startsSearch && older.has && (
          <button className="offline" disabled={older.isBusy} onClick={() => older.load('again')}>{t('parts.more')}</button>
        )}
        {tab === 'all' && typed === undefined && <Archive open={enter} />}
      </List>
      {change.sheet}
      {menu && (
        <RowMenu confirm={(action) => change.confirm(menu.row, action)} row={fresh(menu.row)} at={menu.at} close={() => setMenu(undefined)} rename={() => setNaming(menu.row)} done={found.again} />
      )}
      {naming && <RenameSheet row={fresh(naming)} close={() => setNaming(undefined)} done={found.again} />}
      {showsQuotas && <QuotaSheet accounts={accounts} close={() => setShowsQuotas(false)} />}
    </section>
  );
}
