import type { UiHost } from '@clawket/inbox';
import { useState } from 'react';
import { useComputers } from '../devices/computers';
import { t } from '../i18n/t';
import { direction } from '../look';
import { Icon } from '../parts/icons';
import { Menu, type MenuEntry, type Spot } from '../parts/menu';
import { Sheet } from '../parts/sheet';
import { useStore } from '../store/hooks';

/** Only offer pages that this version of the phone knows how to open. */
export function DevicesButton({ host, devices }: { host: UiHost; devices?: () => void }) {
  const [at, show] = useState<Spot>();
  const [confirm, ask] = useState(false);
  const store = useStore();
  const computers = useComputers(host);
  const title = t('devices.title');
  const entries: MenuEntry[] = [];
  if (computers.enabled) entries.push({ name: computers.name, act: computers.list });
  if (devices) entries.push({ name: computers.enabled ? t('devices.connections') : title, act: devices });
  if (host.kind === 'phone') {
    if (host.can.pages.includes('account')) entries.push({
      name: t('settings.title'), act: () => host.send({ t: 'page', page: { name: 'account' } }),
    });
    if (host.can.classic) entries.push({ name: t('settings.classic'), act: () => ask(true) });
  }
  if (!entries.length) return computers.panel ?? null;
  return (
    <>
      <button
        className="ib" aria-label={title} title={title}
        aria-haspopup={entries.length > 1 ? 'menu' : undefined}
        onClick={(event) => {
          if (entries.length === 1) return entries[0].act();
          const { right, left, bottom } = event.currentTarget.getBoundingClientRect();
          show({ x: direction() < 0 ? left : right, y: bottom, end: true });
        }}
      ><Icon name="devices" size={22} /></button>
      {computers.panel}
      {at && <Menu label={title} at={at} entries={entries} close={() => show(undefined)} />}
      {confirm && (
        <Sheet title={t('settings.classic')} close={() => ask(false)}>
          {(leave) => (
            <div className="sheetBody">
              <p>{t('settings.classicBody')}</p>
              <button className="wideBtn" onClick={() => { leave(); store.saveNow(); host.send({ t: 'classic' }); }}>
                {t('settings.classicGo')}
              </button>
            </div>
          )}
        </Sheet>
      )}
    </>
  );
}
