import type { LinkRef, Open, UiHost } from '@clawket/inbox';
import { readInvite } from '@clawket/link';
import { useEffect, useRef, useState } from 'react';
import { whyAway } from '../home/away';
import { NoAnswer } from '../host/no-answer';
import { listed, say, t } from '../i18n/t';
import { Sheet } from '../parts/sheet';
import { disconnect, pair } from '../source/pair';
import { useShared, useSources, useStore } from '../store/hooks';
import { whyOf } from '../store/outbox';
import type { SourceView } from '../store/sources';
import { useNotifications } from './notifications';
import { BeforeLeaving, Unsent, unsent } from './unsent';

function Computer({ link, source, online, remove, again }: {
  link: LinkRef; source?: SourceView; online: boolean; remove(): void; again?: () => void;
}) {
  const ready = source?.phase === 'live';
  const status = ready ? t('devices.online') : source ? say(whyAway(source, online)) : t('start.connecting');
  const agents = source?.host?.agents.filter((seat) => seat.state !== 'absent').map((seat) => say(seat.name));
  const access = source?.me;
  const state = source?.update?.state;
  const rePair = source?.why === 'removed' || source?.why === 'needs-you';
  const statusLine = state === 'failed' ? t('devices.updateFailed') : state === 'done' ? t('devices.updated')
    : state === 'checking' || state === 'running' ? t('devices.updating')
      : source?.why === 'old-computer' || source?.host?.update ? t('devices.needsUpdate') : '';
  return (
    <div className="computer">
      <h3 dir="auto">{source?.host?.name || link.name || t('home.unnamed')}</h3>
      <p>{status}{access && <> · {t(access.write ? 'devices.canReply' : 'devices.viewOnly')}</>}</p>
      {!!agents?.length && <p dir="auto">{listed(agents)}</p>}
      {statusLine && <p>{statusLine}</p>}
      <div>
        {!ready && rePair && again && <button className="pill" onClick={again}>{t('down.pairAgain')}</button>}
        <button className="pill disconnect" onClick={remove}>{t('devices.disconnect')}</button>
      </div>
    </div>
  );
}

interface Route {
  /** The address is never shown, copied to preferences or included in a diagnostic. */
  address?: string;
  /** Ask the phone about an older format only on a tap after an explicit paste. */
  pasted?: true;
  remove?: LinkRef;
}

export function useComputers(host: UiHost) {
  const store = useStore();
  const notifications = useNotifications(host);
  const sources = useSources();
  const access = useShared((state) => state.access);
  const [links, replace] = useState(host.links);
  const [removed, remember] = useState<{ link: LinkRef; entries: ReturnType<typeof unsent> }[]>([]);
  const notified = useRef(new Map<string, string>());
  // Not while the phone is still reading its accounts: having none yet is not having none.
  const [view, open] = useState<Route | undefined>(() =>
    host.kind === 'phone' && host.can.scan && !host.access.loading && !host.open && !host.sources.length && !host.links.length
      && !Object.keys(host.last?.lists ?? {}).length && !sources.length ? {} : undefined);
  const [waiting, wait] = useState(false);
  const [error, fail] = useState<string>();
  const task = useRef<AbortController>(undefined);
  const show = (route?: Route) => {
    task.current?.abort();
    task.current = undefined;
    wait(false);
    fail(undefined);
    open(route);
  };
  useEffect(() => {
    const receive = (next: Open) => {
      if (next.do === 'pair') {
        show({ address: next.link });
        host.send({ t: 'opened' });
      } else show();
    };
    if (host.open) receive(host.open);
    const off = host.on((message) => {
      if (message.t === 'links') replace(message.links);
      if (message.t === 'open') receive(message.open);
    });
    return () => {
      off();
      task.current?.abort();
    };
  }, [host]);
  // A confirmed revocation is different from a connection that needs another scan.
  // Offer only the pending words. The copy sheet survives the removal of the host and its kept content.
  useEffect(() => {
    if (host.kind !== 'phone') return;
    for (const id of notified.current.keys()) {
      if (!links.some((link) => link.id === id)) notified.current.delete(id);
    }
    for (const link of links) {
      if (notified.current.has(link.id) && notified.current.get(link.id) === link.key) continue;
      const source = sources.find((one) => one.id === link.id && one.kind === 'link');
      if (source?.why !== 'removed') continue;
      notified.current.set(link.id, link.key);
      const entries = unsent(store.now(), link.id);
      remember((all) => [...all, { link, entries }]);
      open((route) => route?.remove?.id === link.id ? undefined : route);
    }
  }, [host, links, sources, store]);
  const revoked = removed[0];
  const sent = useRef<LinkRef>(undefined);
  useEffect(() => {
    if (!revoked || revoked.link === sent.current) return;
    const { link } = revoked;
    sent.current = link;
    if (host.links.some((one) => one.id === link.id && one.key === link.key)) {
      store.saveNow();
      disconnect(host, link);
    }
  }, [host, revoked, store]);
  const request = async (action: 'scan' | 'paste' | 'confirm') => {
    if (task.current) return;
    const job = task.current = new AbortController();
    const { signal } = job;
    wait(true);
    fail(undefined);
    try {
      if (action === 'confirm' && view?.address) {
        store.saveNow();
        if (view.pasted && !readInvite(view.address)) {
          const check = { t: 'scan', raw: view.address } as const;
          const accepted = await host.ask(check, signal);
          if (!signal.aborted) {
            if (accepted && readInvite(accepted)) open({ address: accepted });
            else fail(t('start.badCode'));
          }
          return;
        }
        const linked = await pair(host, view.address, signal);
        if (signal.aborted) return;
        store.toast(t('start.joined', { name: linked.name }));
        show();
      } else {
        const address = action === 'scan' ? await host.ask({ t: 'scan' }, signal) : (await host.ask({ t: 'paste' }, signal)).text;
        if (signal.aborted) return;
        if (address?.trim()) open({ address: address.trim(), ...(action === 'paste' && host.can.scan && { pasted: true }) });
        else fail(t('start.badCode'));
      }
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof NoAnswer && error.code === 'cancelled') {
        if (action === 'confirm' && view?.pasted) show();
        return;
      }
      fail(say(error instanceof NoAnswer && error.why ? error.why : whyOf(error)));
    } finally {
      if (job === task.current) {
        task.current = undefined;
        wait(false);
      }
    }
  };
  const address = view?.address;
  const invite = address ? readInvite(address) : undefined;
  const remove = view?.remove;
  const invalid = address !== undefined && ((!invite && !view?.pasted) || invite === 'newer');
  const canScan = host.kind === 'phone' && host.can.scan;
  const enabled = host.kind === 'phone' && (canScan || links.length > 0);
  const title = remove ? t('devices.disconnect') : links.length && !address ? t('devices.computers') : t('start.connectComputer');
  const problem = invalid ? t(invite === 'newer' ? 'start.newerCode' : 'start.badCode') : error;
  const checks = address !== undefined && !invalid;
  const panel = revoked ? (
    <Sheet key={revoked.link.id} title={revoked.link.name || t('home.unnamed')} close={() => remember((all) => all.slice(1))}>
      {(leave) => (
        <div className="sheetBody computers">
          <p>{t('down.removed')}</p>
          <Unsent host={host} entries={revoked.entries} removed />
          <button className="wideBtn" onClick={leave}>{t('parts.ok')}</button>
        </div>
      )}
    </Sheet>
  ) : view && (
    <Sheet title={title} close={() => show()}>
      {(leave) => (
        <div className="sheetBody computers">
          {remove ? <>
            <h3 dir="auto">{remove.name}</h3>
            <p>{t('devices.disconnectBody')}</p>
            <BeforeLeaving host={host} id={remove.id} />
            <button className="wideBtn" onClick={() => {
              store.saveNow();
              if (host.links.some((link) => link.id === remove.id && link.key === remove.key)) disconnect(host, remove);
              show({});
            }}>{t('devices.disconnect')}</button>
          </> : checks ? <>
            <p>{t('devices.trust')}</p>
            {invite && invite !== 'newer' && typeof invite.relay !== 'string' && <bdi dir="ltr">{invite.relay.origin}</bdi>}
            <button className="wideBtn" disabled={waiting || !!access.loading} onClick={() => request('confirm')}>
              {t(waiting ? 'start.connecting' : 'start.connectComputer')}
            </button>
          </> : <>
            {!links.length && <p>{t('start.how')}</p>}
            {links.map((link) => <Computer key={link.id} link={link} source={sources.find(({ id }) => id === link.id)}
              online={host.online} remove={() => show({ remove: link })} again={canScan ? () => request('scan') : undefined} />)}
            {notifications}
            {canScan && <button className="wideBtn" data-scan disabled={waiting} onClick={() => request('scan')}>{t('start.scan')}</button>}
            {host.can.paste && <button className="pill" disabled={waiting} onClick={() => request('paste')}>{t('composer.paste')}</button>}
          </>}
          {problem && <p role="alert">{problem}</p>}
          {(remove || address !== undefined || waiting) && (
            <button className="pill cancelPair" onClick={() => links.length ? show({}) : leave()}>{t('parts.cancel')}</button>
          )}
        </div>
      )}
    </Sheet>
  );
  return {
    enabled, panel, linked: links.length > 0, name: links.length ? t('devices.computers') : t('start.connectComputer'),
    list: () => show({}),
  };
}
