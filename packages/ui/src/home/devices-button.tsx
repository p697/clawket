import type { UiHost } from '@clawket/inbox';
import { useState } from 'react';
import { useComputers } from '../devices/computers';
import { t } from '../i18n/t';
import { direction } from '../look';
import { Icon } from '../parts/icons';
import { Menu, type MenuEntry, type Spot } from '../parts/menu';

/** Only offer pages that this version of the phone knows how to open. */
export function DevicesButton({ host, devices, nested }: { host: UiHost; devices?: () => void; nested: boolean }) {
  const [at, show] = useState<Spot>();
  const computers = useComputers(host);
  const title = t('devices.title');
  const entries: MenuEntry[] = [];
  // The shell's own way in knows every assistant, and linked computers too. The panel then only lists what is linked.
  const door = host.kind === 'phone' && host.can.pages.includes('connect');
  if (computers.enabled && (!door || computers.linked)) entries.push({ name: computers.name, act: computers.list });
  if (door) entries.push({ name: t('start.connectComputer'), act: () => host.send({ t: 'page', page: { name: 'connect' } }) });
  if (devices) entries.push({ name: computers.enabled ? t('devices.connections') : title, act: devices });
  // The home of the shell has the account.
  if (host.kind === 'phone' && !nested && host.can.pages.includes('account')) entries.push({
    name: t('settings.title'), act: () => host.send({ t: 'page', page: { name: 'account' } }),
  });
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
    </>
  );
}
