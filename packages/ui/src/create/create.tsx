import type { Choice, Project, UiHost } from '@clawket/inbox';
import { useEffect, useRef, useState } from 'react';
import { ChatHost } from '../conversation/context';
import { say, t } from '../i18n/t';
import { useFreeChoice } from '../parts/free-choice';
import { Icon } from '../parts/icons';
import { useSeats, useShared, useStore } from '../store/hooks';
import { Begin } from './begin';
import { People } from './people';
import { canStart, chooseProject, everyone, initial, type Recipient, type Start } from './recipients';

/** The CLI's sign-in belongs to Claude. This page only explains what is involved. */
function ClaudeInfo({ host, accept }: { host: UiHost; accept(): void }) {
  return (
    <div className="claudeInfo">
      <h3>{t('start.claudeTitle')}</h3>
      <p>{t('start.claudeWho')}</p>
      <p>{t('start.claudePlan')}</p>
      <p>{t('start.claudeRegions')}</p>
      <button className="address" onClick={() => host.send({ t: 'open', url: 'https://www.anthropic.com/legal/supported-regions' })}>
        {t('start.claudeSeeRegions')}
      </button>
      <button className="wideBtn" onClick={accept}>{t('notice.gotIt')}</button>
    </div>
  );
}

function remembered(value?: string): Choice {
  if (!value) return {};
  try {
    const choice = JSON.parse(value);
    return {
      ...(typeof choice?.model === 'string' && { model: choice.model }),
      ...((choice?.level === null || typeof choice?.level === 'string') && { level: choice.level }),
      ...(typeof choice?.speed === 'string' && { speed: choice.speed }),
    };
  } catch {
    return {};
  }
}

const canCheck = (who: Recipient) => who.seat.id === 'claude-code' && who.online && !who.locked && who.source.host?.can.check;

export function Create({ host, from, close, open }: {
  host: UiHost; from: Start; close(): void; open(key: string): void;
}) {
  const store = useStore();
  const free = useFreeChoice(host);
  const seats = useSeats();
  const access = useShared((s) => s.access);
  const accepted = useShared((s) => s.prefs['new.claudeInfo'] === '1');
  const all = everyone(seats, access);
  const [last] = useState(() => store.prefs.get('new.agent'));
  const start = initial(all, last, from);
  // Once the user has seen the destination, a lost connection cannot silently change it.
  const [selected, pick] = useState(start.who?.token);
  const who = selected === undefined ? start.who : all.find((one) => one.token === selected);
  const [busy, wait] = useState(false);
  const [picked, chose] = useState(false);
  const [check] = useState(() => from.tapped && who && canCheck(who) && !access.loading ? who : undefined);
  const explain = who?.seat.id === 'claude-code' && !accepted;
  const [places, setPlaces] = useState<Map<string, Project[]>>(() => new Map());
  const [problem, fail] = useState<string>();
  const previous = useRef<Project | null>(undefined);
  const [projects, remember] = useState<Map<string, Project | null>>(() => new Map());
  const [choices, setChoices] = useState<Map<string, Choice>>(() => new Map());
  const inside = who?.seat.place === 'project';
  const seat = who?.id;
  const projectsOf = who && inside ? places.get(who.id) : undefined;
  const placeKey = `new.place/${seat}` as const;
  const project = seat && projectsOf ? projects.has(seat) ? projects.get(seat) ?? undefined
    : chooseProject(projectsOf, from, store.prefs.get(placeKey), previous.current) : undefined;
  const modelKey = `new.model/${who?.source.id}/${who?.token}` as const;
  const choice = choices.get(modelKey) ?? remembered(store.prefs.get(modelKey));
  const allowed = !!who?.online && !who.locked && !access.loading && !explain;
  useEffect(() => {
    if (check && !(check.seat.id === 'claude-code' && !accepted)) void store.act(check.source.id, 'check', { agent: check.id });
  }, [check, store]);
  useEffect(() => {
    if (selected === undefined && who) pick(who.token);
  }, [who, selected]);
  useEffect(() => {
    if (!allowed || !seat || !inside || projectsOf || !who || problem === seat) return;
    let gone = false;
    void store.act(who.source.id, 'projects', { agent: seat }).then((list) => {
      if (gone) return;
      if (list) setPlaces((all) => new Map(all).set(seat, list));
      else fail(seat);
    });
    return () => { gone = true; };
  }, [store, allowed, seat, inside, projectsOf, problem]);
  const choose = (next: Recipient, leave?: () => void) => {
    if (busy || access.loading || !next.online) return;
    if (next.locked) {
      const feature = access.rules.some((rule) => rule.source === next.source.id) ? 'agents' : 'gatewayConnections';
      free.locked({
        source: next.source.source, agent: next.seat.id, person: next.member?.id,
        permits: (access) => canStart(access, next, next.member),
        pro: () => void host.ask({ t: 'pro', feature }).catch(() => {}),
        selected() {
          const { seats, access } = store.now();
          const current = everyone(seats, access).find((one) => one.token === next.token);
          if (current?.online && !current.locked) choose(current, leave);
        },
      });
      return;
    }
    leave?.();
    if (project) previous.current = project;
    if (canCheck(next) && (next.seat.id !== 'claude-code' || accepted)) {
      void store.act(next.source.id, 'check', { agent: next.id });
    }
    pick(next.token);
    chose(true);
    store.prefs.set('new.agent', next.token);
  };
  const approve = () => {
    if (!who || !who.online || who.locked || access.loading) return;
    store.prefs.set('new.claudeInfo', '1');
    if (canCheck(who)) void store.act(who.source.id, 'check', { agent: who.id });
  };
  const select = (next?: Project) => {
    if (!seat) return;
    previous.current = next ?? null;
    remember((all) => new Map(all).set(seat, next ?? null));
    store.prefs.set(placeKey, next?.id ?? '');
  };
  const change = (next: Choice, paid: boolean) => {
    setChoices((all) => new Map(all).set(modelKey, next));
    // A speed billed separately must be picked again on the next visit.
    store.prefs.set(modelKey, JSON.stringify({ ...next, ...(paid && { speed: undefined }) }));
  };
  return (
    <ChatHost value={host}>
      <section className="conv create">
        <header className="top">
          <button className="ib" aria-label={t('parts.back')} onClick={close}><Icon name="back" size={22} /></button>
          <div className="ttl"><h2>{t('home.newChat')}</h2></div>
        </header>
        <div className="scroll">
          <div className="newBody">
            {!picked && start.missed && <p className="help" role="status">{start.missed}</p>}
            <People all={all} now={who} choose={choose} />
            {(!who || !who.online) && <p className="help">{who ? t('home.away', { name: who.owner }) : t('create.connectFirst')}</p>}
            {who?.locked && <p className="help">{say({ say: 'error.locked' })}</p>}
            {explain && who?.online && !who.locked && <ClaudeInfo host={host} accept={approve} />}
            {seat && problem === seat && <button className="pill" onClick={() => fail(undefined)}>{t('parts.retry')}</button>}
          </div>
        </div>
        {who && !explain && !who.locked && (
          <Begin key={JSON.stringify([who.token, project?.id])} who={who} all={all} enabled={allowed && (!inside || !!projectsOf)}
            shortcut={!busy && allowed && (!inside || projectsOf) ? from.shortcut : undefined}
            list={projectsOf} project={project} select={select} choice={choice} change={change} busy={busy} wait={wait} open={open} />
        )}
        {free.sheet}
      </section>
    </ChatHost>
  );
}
