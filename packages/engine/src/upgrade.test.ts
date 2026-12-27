import { join } from 'node:path';
import { KeyPair, pairingFingerprint, toBase64Url } from '@clawket/link';
import { describe, expect, it } from 'vitest';
import { temporaryHome } from '../test/home';
import { Devices, receiverOf } from './devices';
import { may } from './permissions';
import { gatewayOrigin } from './target';
import { readUpgrade, Upgrades, type Pairing } from './upgrade';

const phone = () => ({ key: toBase64Url(KeyPair.create().pub), kind: 'phone' as const, v: 1 as const, name: 'Phone' });
const hub = { endpoint: (agent: string) => agent === 'openclaw' ? 'ws://127.0.0.1:18789' : 'http://127.0.0.1:8642' };
const saved = (id: number, grant: Partial<Pairing> = {}): Pairing => ({
  agent: 'codex', fp: pairingFingerprint(grant.agent ?? 'codex', 'relay', 'saved-' + id)!, write: true,
  ...(grant.agent === 'openclaw' || grant.agent === 'hermes' ? { endpoint: hub.endpoint(grant.agent) } : { moves: [] }), ...grant,
});

const ready = (devices: Devices) => new Upgrades(devices, { ...hub, match: (agent, _project, moves) => moves.map(m => agent + ':' + m.nativeId) });

describe('scopes of saved connections', () => {
  it('unions roots within one Agent, and a full connection absorbs only that Agent', () => {
    const home = temporaryHome(), devices = new Devices(home), upgrade = ready(devices), me = phone();
    const a = join(home, 'one'), b = join(home, 'two');
    upgrade.join(saved(0, { agent: 'claude-code', project: a }), me);
    upgrade.join(saved(1, { project: a }), me);
    expect(upgrade.join(saved(2, { project: b }), me)).toMatchObject({ scope: [
      { agent: 'claude-code', roots: [a] }, { agent: 'codex', roots: [a, b] },
    ] });
    expect(upgrade.join(saved(3), me)).toMatchObject({ scope: [{ agent: 'claude-code', roots: [a] }, { agent: 'codex' }] });
    const restored = new Devices(home);
    expect(restored.all).toHaveLength(1);
    expect(restored.all[0]?.from).toHaveLength(4);
    expect(may(receiverOf(restored.all[0]!), 'send', { agent: 'claude-code', folder: b })).toBe(false);
    devices.change(devices.all[0]!.id, { scope: [{ agent: 'codex', roots: [a] }] });
    expect(upgrade.join(saved(4), me)).toEqual({ ok: false, reason: 'limited' });
  });

  it('does not turn operator.write into approvals, or add a view-only Agent to a writing grant', () => {
    const devices = new Devices(temporaryHome()), upgrade = ready(devices);
    const one = phone();
    upgrade.join(saved(1, { agent: 'openclaw', approve: false }), one);
    const who = receiverOf(devices.all[0]!, hub);
    expect(may(who, 'answer', { agent: 'openclaw' })).toBe(false);
    expect(may(who, 'send', { agent: 'openclaw' })).toBe(true);
    const two = phone();
    upgrade.join(saved(2), two);
    expect(upgrade.join(saved(3, { agent: 'openclaw', write: false }), two)).toEqual({ ok: false, reason: 'limited' });
  });

  it.each(['openclaw', 'hermes'] as const)('keeps %s bound to the same local address and rights', agent => {
    const devices = new Devices(temporaryHome()), me = phone();
    const expected = hub.endpoint(agent);
    let connected: string | undefined = expected.replace(/:([0-9]+)$/, ':9000');
    const live = { endpoint: () => connected };
    const upgrade = new Upgrades(devices, live);
    const pairing = saved(1, { agent, approve: true });
    for (const bad of [undefined, 'http://host.invalid', expected + '/other', expected + '?q=x', expected.replace('127.', 'user@127.')]) {
      expect(gatewayOrigin(agent, bad)).toBeUndefined();
    }
    expect(gatewayOrigin(agent, expected + '/')).toBe(expected);
    expect(upgrade.join(pairing, me)).toEqual({ ok: false, reason: 'limited' });
    expect(devices.all).toHaveLength(0);
    connected = expected;
    const admitted = upgrade.join(pairing, me);
    expect(admitted.ok).toBe(true);
    const who = () => receiverOf(devices.byKey(me.key)!, live);
    expect(may(who(), 'send', { agent })).toBe(true);
    expect(upgrade.history(who()).replaces).toHaveLength(1);
    connected = undefined;
    expect(may(who(), 'send', { agent })).toBe(false);
    expect(upgrade.history(who()).replaces).toEqual([]);
    connected = expected.replace(/:([0-9]+)$/, ':9000');
    expect(may(who(), 'item', { agent })).toBe(false);
    expect(upgrade.join({ ...pairing, endpoint: connected }, me)).toEqual({ ok: false, reason: 'limited' });
    connected = expected;
    expect(upgrade.join(pairing, me)).toEqual(admitted);
    expect(upgrade.join({ ...pairing, approve: false }, me)).toEqual({ ok: false, reason: 'limited' });
    expect(may(who(), 'answer', { agent })).toBe(false);
  });

  it('preserves both directions of a mixed read-only and writable migration', () => {
    const devices = new Devices(temporaryHome()), upgrade = ready(devices), me = phone();
    const read = saved(1, { agent: 'openclaw', write: false, approve: false });
    expect(upgrade.join(read, me)).toMatchObject({ ok: true, write: false });
    expect(upgrade.join(saved(2), me)).toEqual({ ok: false, reason: 'limited' });
    expect(devices.all[0]?.from).toEqual([read.fp]);
    expect(upgrade.history(receiverOf(devices.all[0]!, hub)).replaces).toEqual([{ agent: 'openclaw', fp: read.fp }]);
  });

  it('advertises only still-covered pairing fingerprints, without disclosing project metadata', () => {
    const home = temporaryHome(), devices = new Devices(home), upgrade = ready(devices), me = phone();
    const a = saved(0, { project: join(home, 'one') }), b = saved(1, { project: join(home, 'two') });
    upgrade.join(a, me);
    upgrade.join(b, me);
    upgrade.join(saved(2), me);
    const id = devices.all[0]!.id;
    devices.change(id, { scope: [{ agent: 'codex', roots: [b.project!] }] });
    const restored = new Devices(home);
    expect(ready(restored).history(receiverOf(restored.byId(id)!)).replaces).toEqual([{ agent: b.agent, fp: b.fp }]);
    restored.change(id, { write: false });
    expect(ready(restored).history(receiverOf(restored.byId(id)!)).replaces).toEqual([]);
  });

  it('keeps unmapped or private sessions on the Bridge and rejects ambiguous indices and injected metadata', () => {
    const home = temporaryHome(), devices = new Devices(home), upgrade = ready(devices), me = phone();
    for (const pairing of [saved(0, { agent: 'pi', project: home }), saved(1, { moves: undefined })]) {
      expect(upgrade.join(pairing, me)).toEqual({ ok: false, reason: 'limited' });
    }
    expect(devices.all).toHaveLength(0);
    const one = { key: 'old', nativeId: 'thread' };
    for (const moves of [[{}], [one, one], [one, { ...one, key: 'other' }], [one, { ...one, nativeId: 'other' }],
      [{ ...one, title: 'not-an-id' }], [{ ...one, key: '/private' }], [{ ...one, nativeId: '' }], 'all']) {
      expect(readUpgrade({ pairing: { ...saved(0), moves }, phone: me }, true)).toBeUndefined();
    }
    expect(readUpgrade({ pairing: saved(0), phone: { ...me, moves: [one] } }, true)?.pairing.moves).toEqual([]);
  });

  it('persists aliases per device, suspends a conflicting retry and accepts the original authorized pairing again', () => {
    const home = temporaryHome(), devices = new Devices(home), me = phone(), other = phone();
    const upgrade = ready(devices), a = saved(0, { project: home, moves: [{ key: 'old', nativeId: 'same' }] });
    const b = saved(1, { moves: [{ key: 'other', nativeId: 'same' }] });
    const admitted = upgrade.join(a, me);
    expect(upgrade.join(a, me)).toEqual(admitted);
    upgrade.join(b, other);
    const restored = new Devices(home), live = ready(restored), who = receiverOf(restored.byKey(me.key)!);
    expect(live.history(who).was.get('codex:same')).toEqual([a.fp + '/old']);
    expect(live.history(receiverOf(restored.byKey(other.key)!)).was.get('codex:same')).toEqual([b.fp + '/other']);
    expect(live.join({ ...a, project: undefined }, me)).toEqual({ ok: false, reason: 'limited' });
    expect(live.history(who).replaces).toEqual([]);
    expect(live.join(a, me)).toEqual(admitted);
    expect(live.history(who).was.get('codex:same')).toEqual([a.fp + '/old']);
    restored.remove(who.id);
    expect(live.join(a, me)).toEqual({ ok: false, reason: 'removed' });
    expect(live.history(who).was.size).toBe(0);
  });

  it('limits new grants per Agent, without charging the same join twice', () => {
    const upgrade = ready(new Devices(temporaryHome())), first = phone();
    const result = upgrade.join(saved(0), first, 0);
    for (let n = 1; n < 10; n++) expect(upgrade.join(saved(n), phone(), 0).ok).toBe(true);
    expect(upgrade.join(saved(0), first, 0)).toEqual(result);
    expect(upgrade.join(saved(10), phone(), 0)).toEqual({ ok: false, reason: 'limited' });
    expect(upgrade.join(saved(11, { agent: 'hermes' }), phone(), 0).ok).toBe(true);
    expect(upgrade.join(saved(12), phone(), 3_600_001).ok).toBe(true);
  });
});
