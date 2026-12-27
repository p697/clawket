import { freeMember, type Access, type AgentId, type Source, type UiHost } from '@clawket/inbox';
import { useCallback, useEffect, useRef, useState } from 'react';
import { say, t, times } from '../i18n/t';
import { useShared, useStore } from '../store/hooks';
import type { State } from '../store/state';
import { Sheet } from './sheet';

interface Choice {
  source: Source;
  agent: AgentId;
  person?: string;
  /** Absent for the new-conversation picker. */
  main?: boolean;
  permits(access: Access): boolean;
  epoch: number;
  pro(): void;
  selected(): void;
}

function destination(state: State, choice: Choice) {
  return state.seats.find(({ source, seat }) => source.source === choice.source && source.epoch === choice.epoch &&
    source.phase === 'live' && seat.state === 'ready' && seat.id === choice.agent);
}

/** Offer a change only when it can open this exact conversation or recipient. The phone decides access. */
function eligible(state: State, choice: Choice) {
  const { access } = state;
  if (choice.source.kind !== 'link' || access.loading || access.full) return;
  if (access.rules.some((r) => r.source === choice.source.id && (!r.agent || r.agent === choice.agent))) return;
  const target = destination(state, choice);
  if (!target) return;
  const { seat } = target;
  if (seat.place === 'person' && (!choice.person || freeMember(seat)?.id !== choice.person || choice.main === false)) return;
  return target;
}

function ChoiceSheet({ host, choice, close }: { host: UiHost; choice: Choice; close(): void }) {
  const store = useStore();
  const access = useShared((s) => s.access);
  const target = useShared((s) => destination(s, choice));
  const offered = useShared((s) => !!eligible(s, choice));
  const [failed, fail] = useState(false);
  const [busy, wait] = useState(false);
  const gone = useRef(false);
  const changing = useRef(false);
  const until = access.nextSwitch;
  const [, refresh] = useState(0);
  useEffect(() => {
    if (!until || until <= Date.now()) return;
    const timer = setTimeout(() => refresh((n) => n + 1), Math.min(0x7fffffff, until - Date.now() + 25));
    return () => clearTimeout(timer);
  }, [until]);
  useEffect(() => {
    gone.current = false;
    const off = host.on((m) => { if (m.t === 'open') { gone.current = true; close(); } });
    return () => { gone.current = true; off(); };
  }, [host, close]);
  useEffect(() => { if (!target || (!busy && !offered)) close(); }, [busy, target, offered, close]);
  const allowed = (access: Access) => !access.loading && choice.permits(access);
  const change = async () => {
    const state = store.now();
    if (changing.current || !eligible(state, choice) || (state.access.nextSwitch ?? 0) > Date.now()) return;
    changing.current = true;
    wait(true);
    fail(false);
    try {
      const granted = await host.ask({ t: 'free', source: choice.source.id, agent: choice.agent });
      if (gone.current) return;
      const current = store.now();
      if (destination(current, choice) && allowed(granted) && allowed(current.access)) {
        close();
        choice.selected();
        return;
      }
    } catch { /* The shell can deny a change even if the page still thinks it is available. */ }
    if (gone.current) return;
    changing.current = false;
    fail(true);
    wait(false);
  };
  const name = say(target?.seat.name);
  const cooling = until !== undefined && until > Date.now();
  return (
    <Sheet title={[name, target?.source.host?.name].filter(Boolean).join(' · ')} close={close}>
      {() => (
        <div className="sheetBody freeChoice">
          <p>{t('conv.freeNotice')}</p>
          {failed && <p role="alert">{t('conv.freeFailed')}</p>}
          {cooling && <p className="help">{t('conv.useFreeAt', { time: times.until(until) })}</p>}
          <button className="wideBtn" disabled={busy || cooling || !offered} onClick={change}>
            {t('conv.useFree', { agent: name })}
          </button>
          <button className="pill" disabled={busy} onClick={() => { close(); choice.pro(); }}>{t('conv.seePro')}</button>
        </div>
      )}
    </Sheet>
  );
}

export function useFreeChoice(host: UiHost) {
  const store = useStore();
  const [choice, set] = useState<Choice>();
  const close = useCallback(() => set(undefined), []);
  const locked = (target: Omit<Choice, 'epoch'>) => {
    const state = store.now();
    if (state.access.loading) return;
    const view = state.sources.find(({ source }) => source === target.source);
    const next = view && { ...target, epoch: view.epoch };
    if (host.kind === 'phone' && next && eligible(state, next)) set(next);
    else target.pro();
  };
  return { locked, sheet: choice && <ChoiceSheet host={host} choice={choice} close={close} /> };
}
