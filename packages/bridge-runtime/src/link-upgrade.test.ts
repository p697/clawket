import { expect, it, vi } from 'vitest';
import { handleUpgrade, LINK_JOIN_METHOD, LINK_OFFER_METHOD, upgradeHealth } from './link-upgrade.js';

it('keeps the engine off by default, degrades cleanly and never forwards phone-supplied privileges', async () => {
  const upgrade = vi.fn(async () => ({ ok: false as const, reason: 'not_ready' as const }));
  const on = { available: () => true, upgrade };
  const off = { available: () => false, upgrade };
  expect(upgradeHealth()).toEqual({});
  expect(upgradeHealth(off)).toEqual({});
  expect(upgradeHealth(on)).toEqual({ linkUpgrade: 1 });
  const phone = { v: 1, key: 'a'.repeat(43), name: 'Phone', kind: 'phone' };
  expect(await handleUpgrade(undefined, LINK_OFFER_METHOD, phone)).toEqual({ ok: false, reason: 'unavailable' });
  expect(await handleUpgrade(off, LINK_OFFER_METHOD, phone)).toEqual({ ok: false, reason: 'disabled' });
  for (const bad of [null, {}, { v: 2 }, { ...phone, key: '' }]) {
    expect(await handleUpgrade(on, LINK_JOIN_METHOD, bad)).toEqual({ ok: false, reason: 'unavailable' });
  }
  expect(upgrade).not.toHaveBeenCalled();
  await handleUpgrade(on, LINK_OFFER_METHOD, { v: 1, scope: 'all' });
  expect(upgrade).toHaveBeenCalledWith(undefined, undefined);
  await handleUpgrade(on, LINK_JOIN_METHOD, { ...phone, write: true, scope: 'all', project: '/private' });
  expect(upgrade).toHaveBeenCalledWith(phone, undefined);
  upgrade.mockRejectedValueOnce(new Error('sensitive native failure'));
  expect(await handleUpgrade(on, LINK_JOIN_METHOD, phone)).toEqual({ ok: false, reason: 'unavailable' });
});
