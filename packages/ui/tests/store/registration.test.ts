import type { HostCan, LinkRef, PushReg } from '@clawket/inbox';
import { expect, it, vi } from 'vitest';
import { Registrations } from '../../src/devices/registration';
import { computer, page, pass, shell, useClock } from './bench';

useClock();
const link: LinkRef = { id: 'desk', name: 'Studio', room: 'example', near: [], relay: '', invited: '', pub: '', key: '' };
const can = { notify: 'on', notifyBody: true } as HostCan;

it('never registers an unsupported, offline or 3.x source, including after an in-flight token request', async () => {
  const desk = computer('desk', [], { host: { can: { push: true } } });
  const old = computer('old', [], { kind: 'connection', host: { can: { push: true } } });
  const other = computer('other', []);
  const { store, host } = await page([desk, old, other], shell({ can, links: [link] }));
  const request = vi.spyOn(host, 'ask').mockResolvedValue({ on: false });
  const send = vi.spyOn(store, 'ask').mockResolvedValue({});
  const client = new Registrations(host, store, vi.fn());
  client.update(store.now().sources, 0);
  desk.fall();
  client.update(store.now().sources, 0);
  await pass();
  expect(request).toHaveBeenCalledTimes(1);
  expect(request).toHaveBeenCalledWith({ t: 'push/reg', link: 'desk' });
  expect(send).not.toHaveBeenCalled();
  desk.rise();
  await pass();
  client.update(store.now().sources, 0);
  await pass();
  expect(send).toHaveBeenCalledWith('desk', 'push', { on: false });
});

it('discards stale registrations when a new token or privacy preference arrives', async () => {
  const source = computer('desk', [], { host: { can: { push: true } } });
  const { store, host } = await page([source], shell({ can, links: [link] }));
  const next: PushReg = { on: true, platform: 'android', lang: 'en', token: 'sample', key: '', kid: '', need: true, done: true, body: false };
  const request = vi.spyOn(host, 'ask').mockResolvedValueOnce({ ...next, body: true }).mockResolvedValue(next);
  const send = vi.spyOn(store, 'ask').mockResolvedValue({});
  const client = new Registrations(host, store, vi.fn());
  for (const revision of [1, 2, 3, 3]) client.update(store.now().sources, revision);
  await pass();
  client.update(store.now().sources, 3);
  await pass();
  expect(request).toHaveBeenCalledTimes(2);
  expect(send).toHaveBeenCalledExactlyOnceWith('desk', 'push', next);
});
