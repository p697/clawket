import { join } from 'node:path';
import { KeyPair, pairingFingerprint, toBase64Url } from '@clawket/link';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../test/home';
import { Devices, receiverOf } from './devices';
import { may } from './permissions';
import { Upgrades, type Pairing } from './upgrade';

const phone = () => ({ key: toBase64Url(KeyPair.create().pub), kind: 'phone' as const, v: 1 as const, name: 'Phone' });
const saved = (id: number, grant: Partial<Pairing> = {}): Pairing => ({
  agent: 'codex', fp: pairingFingerprint('codex', 'relay', 'saved-' + id)!, write: true, ...grant,
});

describe('scopes of saved connections', () => {
  it('unions roots within one Agent, and a full connection absorbs only that Agent', () => {
    const home = temporaryHome(), devices = new Devices(home), upgrade = new Upgrades(devices), me = phone();
    const a = join(home, 'one'), b = join(home, 'two');
    upgrade.join(saved(0, { agent: 'pi', project: a }), me);
    upgrade.join(saved(1, { project: a }), me);
    expect(upgrade.join(saved(2, { project: b }), me)).toMatchObject({ scope: [
      { agent: 'pi', roots: [a] }, { agent: 'codex', roots: [a, b] },
    ] });
    expect(upgrade.join(saved(3), me)).toMatchObject({ scope: [{ agent: 'pi', roots: [a] }, { agent: 'codex' }] });
    const restored = new Devices(home);
    expect(restored.all).toHaveLength(1);
    expect(restored.all[0]?.from).toHaveLength(4);
    expect(may(receiverOf(restored.all[0]!), 'send', { agent: 'pi', folder: b })).toBe(false);
    devices.change(devices.all[0]!.id, { scope: [{ agent: 'codex', roots: [a] }] });
    expect(upgrade.join(saved(4), me)).toEqual({ ok: false, reason: 'limited' });
  });

  it('does not turn operator.write into approvals, or add a view-only Agent to a writing grant', () => {
    const devices = new Devices(temporaryHome()), upgrade = new Upgrades(devices);
    const one = phone();
    upgrade.join(saved(1, { agent: 'openclaw', approve: false }), one);
    const who = receiverOf(devices.all[0]!);
    expect(may(who, 'answer', { agent: 'openclaw' })).toBe(false);
    expect(may(who, 'send', { agent: 'openclaw' })).toBe(true);
    const two = phone();
    upgrade.join(saved(2), two);
    expect(upgrade.join(saved(3, { agent: 'openclaw', write: false }), two)).toEqual({ ok: false, reason: 'limited' });
  });

  it('preserves both directions of a mixed read-only and writable migration', () => {
    const devices = new Devices(temporaryHome()), upgrade = new Upgrades(devices), me = phone();
    const read = saved(1, { agent: 'openclaw', write: false, approve: false });
    expect(upgrade.join(read, me)).toMatchObject({ ok: true, write: false });
    expect(upgrade.join(saved(2), me)).toEqual({ ok: false, reason: 'limited' });
    expect(devices.all[0]?.from).toEqual([read.fp]);
    expect(devices.replaces(receiverOf(devices.all[0]!))).toEqual([{ agent: 'openclaw', fp: read.fp }]);
  });

  it('advertises only still-covered pairing fingerprints, without disclosing project metadata', () => {
    const home = temporaryHome(), devices = new Devices(home), upgrade = new Upgrades(devices), me = phone();
    const a = saved(0, { project: join(home, 'one') }), b = saved(1, { project: join(home, 'two') });
    upgrade.join(a, me);
    upgrade.join(b, me);
    upgrade.join(saved(2), me);
    const id = devices.all[0]!.id;
    devices.change(id, { scope: [{ agent: 'codex', roots: [b.project!] }] });
    const restored = new Devices(home);
    expect(restored.replaces(receiverOf(restored.byId(id)!))).toEqual([{ agent: b.agent, fp: b.fp }]);
    restored.change(id, { write: false });
    expect(restored.replaces(receiverOf(restored.byId(id)!))).toEqual([]);
  });

  it('limits new grants per Agent, without charging the same join twice', () => {
    const upgrade = new Upgrades(new Devices(temporaryHome())), first = phone();
    const result = upgrade.join(saved(0), first, 0);
    for (let n = 1; n < 10; n++) expect(upgrade.join(saved(n), phone(), 0).ok).toBe(true);
    expect(upgrade.join(saved(0), first, 0)).toEqual(result);
    expect(upgrade.join(saved(10), phone(), 0)).toEqual({ ok: false, reason: 'limited' });
    expect(upgrade.join(saved(11, { agent: 'hermes' }), phone(), 0).ok).toBe(true);
    expect(upgrade.join(saved(12), phone(), 3_600_001).ok).toBe(true);
  });
});
