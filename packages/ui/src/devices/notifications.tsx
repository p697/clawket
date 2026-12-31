import type { UiHost } from '@clawket/inbox';
import { useEffect, useMemo, useState } from 'react';
import { t } from '../i18n/t';
import { useShared, useSources, useStore } from '../store/hooks';
import { Registrations } from './registration';

export function useNotifications(host: UiHost) {
  const store = useStore();
  const sources = useSources();
  const access = useShared(state => state.access);
  const [revision, refresh] = useState(0);
  const [can, setCan] = useState(host.can);
  const [failed, record] = useState<string[]>([]);
  const [busy, wait] = useState(false);
  const [error, fail] = useState(false);
  const registrations = useMemo(() => new Registrations(host, store, (id, failed) => {
    record(old => old.includes(id) === failed ? old : failed ? [...old, id] : old.filter(value => value !== id));
  }), [host, store]);

  useEffect(() => {
    const off = host.on(message => {
      if (message.t === 'can') setCan(message.can);
      if (message.t === 'push') refresh(before => before + 1);
      if (message.t === 'push/try') {
        const { link, n } = message;
        void registrations.test(store.now().sources, link).then(result => host.send({ t: 'push/tried', n, ...result }));
      }
    });
    return () => { off(); registrations.stop(); };
  }, [host, registrations, store]);
  useEffect(() => {
    registrations.update(sources, revision);
  }, [registrations, revision, host.language, host.links, can, sources, access]);

  const available = host.kind === 'phone' && can.notify !== 'no' && sources.some(source =>
    source.kind === 'link' && source.host?.can.push && host.links.some(link => link.id === source.id));
  if (!available) return;
  const on = can.notify === 'on';
  const denied = can.notify === 'denied';
  const change = async (on: boolean, body?: boolean) => {
    wait(true);
    fail(false);
    try {
      const result = await host.ask({ t: 'push', on, ...(body !== undefined && { body }) });
      fail(on && result !== 'on' && result !== 'denied');
    } catch { fail(true); }
    finally { wait(false); }
  };
  return (
    <section className="computer noticeOptions">
      <label>
        {t('notice.title')}
        <input type="checkbox" role="switch" disabled={busy || denied} checked={on}
          onChange={event => void change(event.currentTarget.checked)} />
      </label>
      <p>{t(denied ? 'notice.systemOff' : 'notice.viaCloud')}</p>
      {on && can.notifyBody !== undefined && <>
        <label>
          {t('notice.body')}
          <input type="checkbox" role="switch" disabled={busy} checked={can.notifyBody}
            onChange={event => void change(true, event.currentTarget.checked)} />
        </label>
        <p>{t('notice.bodyOff')}</p>
      </>}
      {(error || (on && !!failed.length)) && <p role="alert">{t('notice.cannot')}</p>}
    </section>
  );
}
