import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import type { SourceEvent } from '@clawket/inbox';
import { KeyPair } from '@clawket/link';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { names, temporaryHome } from '../test/home';
import { FakeHub } from '../test/hub';
import { NEAR, Phone, RELAY, listenHere, read } from '../test/phone';
import type { Gate } from './gate';
import { Tunnel, type TunnelOptions } from './tunnel';

const open: { close(): unknown }[] = [];
beforeEach(listenHere);
afterEach(async () => {
  for (const one of open.splice(0).reverse()) await one.close();
  vi.restoreAllMocks();
  vi.useRealTimers();
});
const until = <T>(what: () => T): Promise<NonNullable<T>> => vi.waitFor(() => {
  const found = what();
  if (!found) throw new Error(`Never: ${what.toString()}`);
  return found;
}, { timeout: 8000, interval: 10 });

/** A computer whose relay cannot be reached. */
function computer(home = temporaryHome(), options: Partial<TunnelOptions> = {}) {
  const hub = new FakeHub();
  const tunnel = new Tunnel({
    home, hub, relay: { origin: 'http://127.0.0.1:1', as: { origin: RELAY } }, addresses: async () => [NEAR], proxy: async () => undefined, ...options,
  });
  open.push(tunnel);
  const told: SourceEvent[] = [];
  const owner: Gate = tunnel.owner((event) => told.push(event));
  const ask = async (name: string, params: object = {}): Promise<any> => {
    const answer = await owner.request(name, params);
    return answer.ok ? answer.json : { code: answer.code, error: answer.error };
  };
  const host = () => told.map((event) => (event.t === 'hello' || event.t === 'host' ? event.host : undefined)).filter(Boolean).at(-1)!;
  const port = () => host().reach?.near[0]?.port;
  const phone = (invite: ConstructorParameters<typeof Phone>[0], self?: KeyPair, name?: string): Phone => {
    const one = new Phone(invite, { port: port()! }, self, name);
    open.push(one);
    return one;
  };
  const pair = async (rights: object = {}): Promise<Phone> => {
    const paired = phone(read((await ask('invite', rights)).url));
    await until(() => paired.hello);
    return paired;
  };
  return { home, hub, tunnel, told, ask, host, port, phone, pair };
}

describe('the first invitation', () => {
  it('is what turns the link on, and nothing is there before it', async () => {
    const { home, ask, host, pair } = computer();
    expect(names(home)).toEqual([]);
    expect(host()).toMatchObject({ away: { on: false, ok: false }, lan: { on: false, ok: false }, devices: [] });
    expect(host()).not.toHaveProperty('reach');
    const { url, until: end } = await ask('invite');
    expect(end - Date.now()).toBeGreaterThan(290_000);
    expect(read(url)).toMatchObject({ relay: { origin: RELAY } });
    await until(() => host().lan?.ok);
    expect(host()).toMatchObject({ away: { on: true }, lan: { on: true, ok: true }, reach: { relay: 'http://127.0.0.1:1', near: [{ host: NEAR }] } });
    expect((await pair()).hello.me).toMatchObject({ owner: false, write: true });
  });

  it('leaves off what the owner has turned off', async () => {
    const { ask, host } = computer();
    expect(await ask('away', { on: false })).toMatchObject({ away: { on: false } });
    await ask('invite');
    expect(host()).toMatchObject({ away: { on: false }, lan: { on: true } });
    expect(await ask('lan', { on: false })).toMatchObject({ lan: { on: false, ok: false } });
    expect(await ask('invite')).toEqual({ code: 'refused', error: { say: 'error.needAway' } });
  });

  it('is refused when no device could follow it', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const { ask } = computer(undefined, { addresses: async () => [] });
    const invite = async () => {
      const asked = ask('invite');
      await vi.advanceTimersByTimeAsync(6000);
      return asked;
    };
    expect(await invite()).toEqual({ code: 'refused', error: { say: 'error.relayOffline' } });
    await ask('away', { on: false });
    expect(await invite()).toEqual({ code: 'refused', error: { say: 'error.noNetwork' } });
  });

  it('gives no rights nobody has named', async () => {
    const { ask } = computer();
    for (const params of [{ scope: 'some' }, { scope: [{ agent: 'codex', roots: 'x' }] }, { scope: null }, { write: 'yes' }]) {
      expect(await ask('invite', params), JSON.stringify(params)).toMatchObject({ code: 'refused' });
    }
  });
});

describe('a code', () => {
  it('lets in one device, with the rights of the invitation, and the owner hears of it', async () => {
    const { ask, told, host, phone, tunnel } = computer();
    const invite = read((await ask('invite', { write: false, scope: [{ agent: 'codex' }] })).url);
    const first = phone(invite, undefined, '  My\u202e\n phone ');
    await until(() => first.hello);
    expect(first.hello.me).toEqual({ id: expect.any(String), owner: false, write: false, limited: true });
    const joined = await until(() => told.find(({ t }) => t === 'joined'));
    expect(joined).toEqual({ t: 'joined', id: first.hello.me.id, name: 'My phone', via: 'code' });
    expect(host().devices).toMatchObject([{ id: first.hello.me.id, name: 'My phone', kind: 'phone', write: false, scope: [{ agent: 'codex' }] }]);
    expect(first.hello.host.devices).toHaveLength(1);
    const second = phone(invite);
    await until(() => second.down === 'stranger');
    expect(second.said).toEqual([]);
    expect(host().devices).toHaveLength(1);
    expect(tunnel.receiver(first.hello.me.id)).toMatchObject({ write: false, owner: false });
  });

  it('is cancelled by the next one, and a wrong one harms nobody else', async () => {
    const { ask, phone, hub } = computer();
    const old = read((await ask('invite')).url);
    const next = read((await ask('invite')).url);
    const late = phone(old);
    await until(() => late.down === 'stranger');
    for (let guess = 0; guess < 5; guess += 1) {
      const thief = phone({ ...next, code: Buffer.alloc(16, guess).toString('base64url') });
      await until(() => thief.down === 'stranger');
      expect(thief.said).toEqual([]);
    }
    const right = phone(next);
    await until(() => right.hello);
    // Nobody but the owner and the right phone ever came as far as the hub.
    expect(hub.log.filter((line) => line.startsWith('attach'))).toHaveLength(2);
  });

  it('stays good when the device could not be stored', async () => {
    const { ask, phone, home, host } = computer();
    const invite = read((await ask('invite')).url);
    mkdirSync(join(home, 'devices.json.tmp'));
    const early = phone(invite);
    await until(() => early.down === 'stranger');
    expect(host().devices).toEqual([]);
    rmSync(join(home, 'devices.json.tmp'), { recursive: true });
    const later = phone(invite);
    await until(() => later.hello);
  });
});

describe('a stranger', () => {
  it('learns nothing, whatever it asks', async () => {
    const { ask, phone, hub } = computer();
    const { pub, room } = read((await ask('invite')).url);
    const stranger = phone({ pub, room });
    await until(() => stranger.down === 'stranger');
    expect(stranger.said).toEqual([]);
    expect(await stranger.ask('conv', { key: 'codex:app' })).toMatchObject({ code: 'offline' });
    expect(hub.asked).toEqual([]);
  });
});

describe('a device', () => {
  it('comes back after a restart, at the same address and without a code', async () => {
    const first = computer();
    const phone = await first.pair();
    const port = first.port();
    phone.close();
    await first.tunnel.close();
    const files = names(first.home);
    const second = computer(first.home);
    await until(() => second.host().lan?.ok);
    expect(second.port()).toBe(port);
    const { pub, room } = read((await second.ask('invite')).url);
    const again = second.phone({ pub, room }, phone.self);
    await until(() => again.hello);
    expect(again.hello.me).toEqual(phone.hello.me);
    expect(files).toEqual(['devices.json', 'devices.json.bak', 'identity.json', 'identity.json.bak']);
  });

  it('works through the hub within its rights, and never gives an owner’s command', async () => {
    const { pair, hub, host } = computer();
    const phone = await pair({ write: false });
    expect(await phone.ask('conv', { key: 'codex:app' })).toMatchObject({ key: 'codex:app', route: { how: 'no' } });
    expect(await phone.ask('send', { key: 'codex:app', text: 'x', nonce: 'n' })).toEqual({ code: 'forbidden', error: { say: 'error.viewOnly' } });
    for (const name of ['invite', 'device', 'pair', 'away', 'lan', 'setup', 'retire', 'show']) {
      expect(await phone.ask(name, { id: phone.hello.me.id, write: true, on: false, yes: true })).toEqual({ code: 'forbidden', error: { say: 'error.ownerOnly' } });
    }
    expect(host().devices[0]!.write).toBe(false);
    expect((await phone.ask('bytes', { ref: 'x@codex:app', at: 0, n: 5 })).length).toBe(5);
    phone.channel.view('codex:app');
    phone.channel.front(true);
    await until(() => hub.log.includes(`front ${phone.hello.me.id} true`));
    expect(hub.log).toContain(`view ${phone.hello.me.id} codex:app`);
  });

  it('is cut off at once when the owner removes it, on every line, and comes back only with a new code', async () => {
    const { pair, phone, ask, hub, host, tunnel } = computer();
    const lost = await pair();
    const { id } = lost.hello.me;
    const { pub, room } = read((await ask('invite')).url);
    const tab = phone({ pub, room }, lost.self);
    await until(() => tab.hello);
    let finish = (_value?: unknown): void => {};
    hub.answer = (name) => (name === 'conv' ? new Promise((done) => { finish = done; }) : undefined);
    const reading = lost.ask('conv', { key: 'codex:app' });
    await until(() => hub.asked.some(({ name }) => name === 'conv'));
    const [heard, asked] = [lost.said.length, hub.asked.length];
    const removal = ask('device', { id, remove: true });
    // Before anything else has happened: the removal counts from the command on.
    hub.tell({ t: 'touch', key: 'codex:app' });
    expect(tunnel.receiver(id)).toBeUndefined();
    expect([...hub.open.keys()].map((by) => by.id)).toEqual(['here']);
    expect(await removal).toEqual({});
    finish({ secret: true });
    await until(() => lost.down === 'removed' && tab.down === 'removed');
    // Either way without what was read.
    expect((await reading).code).toMatch(/^(?:gone|failed)$/);
    expect(lost.said).toHaveLength(heard);
    await until(() => lost.sockets === 0 && tab.sockets === 0);
    expect(host().devices).toEqual([]);
    const again = phone({ pub, room }, lost.self);
    await until(() => again.down === 'removed');
    expect(hub.asked).toHaveLength(asked);
    expect(await ask('device', { id, write: true })).toEqual({ code: 'refused', error: { say: 'error.notPaired' } });
    const back = phone(read((await ask('invite')).url), lost.self);
    await until(() => back.hello);
    expect(back.hello.me.id).not.toBe(id);
  });

  it('is cut off as well when the disk refuses the removal, and the owner is told', async () => {
    const { pair, ask, home, host, tunnel } = computer();
    const lost = await pair();
    mkdirSync(join(home, 'devices.json.tmp'));
    expect(await ask('device', { id: lost.hello.me.id, remove: true })).toEqual({ code: 'failed', error: { say: 'error.uncertain' } });
    await until(() => lost.down === 'removed');
    expect(host().devices).toEqual([]);
    expect(tunnel.troubles).toEqual([{ file: 'devices.json', what: 'unsaved' }]);
    rmSync(join(home, 'devices.json.tmp'), { recursive: true });
  });

  it('gets a new hello when its rights change', async () => {
    const { pair, ask, host, hub } = computer();
    const phone = await pair();
    const { id } = phone.hello.me;
    const count = () => phone.said.filter(({ t }) => t === 'hello').length;
    expect(await ask('device', { id, scope: [{ agent: 'codex', roots: ['/work/app'] }], name: 'Mine' })).toEqual({});
    await until(() => count() === 2);
    expect(phone.hello).toMatchObject({ me: { limited: true }, items: [{ key: 'codex:app' }, { key: 'codex:deep' }] });
    expect(await phone.ask('conv', { key: 'codex:secret' })).toEqual({ code: 'gone', error: { say: 'route.gone' } });
    await ask('device', { id, write: false });
    await until(() => count() === 3);
    expect(phone.hello.me).toEqual({ id, owner: false, write: false, limited: true });
    expect(await ask('device', { id, scope: 'nothing' })).toMatchObject({ code: 'refused' });
    expect(await ask('device', { id, name: ' \n ' })).toEqual({});
    expect(host().devices).toMatchObject([{ name: 'Mine', write: false, scope: [{ agent: 'codex' }] }]);
    expect(count()).toBe(3);
    // The hub signs what the device sends with the name it has now.
    await ask('device', { id, name: 'Yours' });
    expect([...hub.open.keys()].find((by) => by.id === id)?.name).toBe('Yours');
  });

  it('that is here already goes on with the rights of a new code, and the owner sees them', async () => {
    const { pair, phone, ask, host } = computer();
    const first = await pair({ write: false, scope: [{ agent: 'codex' }] });
    const { id } = first.hello.me;
    for (const rights of [{ write: true, scope: 'all' }, { write: false, scope: [{ agent: 'claude-code' }] }]) {
      const again = phone(read((await ask('invite', rights)).url), first.self);
      await until(() => again.hello?.me.write === rights.write && first.hello.me.write === rights.write);
      expect(host().devices).toMatchObject([{ id, ...rights }]);
      again.close();
    }
  });

  it('asks for the rest, and only the owner can give it', async () => {
    const { pair, ask, told, tunnel } = computer();
    const phone = await pair({ scope: [{ agent: 'codex' }], write: false });
    const { id } = phone.hello.me;
    expect(await phone.ask('more')).toEqual({});
    expect(await phone.ask('more')).toEqual({});
    const asked = { t: 'pair', id, device: id, name: 'Phone', scope: 'all' };
    expect(told.filter(({ t }) => t === 'pair')).toEqual([asked]);
    const later: SourceEvent[] = [];
    tunnel.owner((event) => later.push(event));
    expect(later).toEqual([expect.objectContaining({ t: 'hello' }), asked]);
    expect(await ask('pair', { id: 'other', yes: true })).toEqual({ code: 'refused', error: { say: 'error.pairExpired' } });
    expect(await ask('pair', { id, yes: true })).toEqual({});
    await until(() => !phone.hello.me.limited);
    // The right to write is not part of the question.
    expect(phone.hello).toMatchObject({ me: { write: false } });
    expect(phone.hello.items).toHaveLength(5);
    expect(told.at(-1)).toMatchObject({ t: 'host' });
    expect(told.filter(({ t }) => t === 'paired')).toEqual([{ t: 'paired', id }]);
    expect(await phone.ask('more')).toEqual({});
    expect(told.filter(({ t }) => t === 'pair')).toHaveLength(1);
  });

  it('that was told no keeps what it had and is not heard again at once', async () => {
    const { pair, ask, told } = computer();
    const phone = await pair({ scope: [{ agent: 'codex' }] });
    await phone.ask('more');
    expect(await ask('pair', { id: phone.hello.me.id, yes: false })).toEqual({});
    expect(await phone.ask('more')).toEqual({ code: 'refused', error: { say: 'error.tooFast' } });
    expect(phone.said.filter(({ t }) => t === 'hello')).toHaveLength(1);
    expect(told.filter(({ t }) => t === 'pair')).toHaveLength(1);
  });

  it('leaves by itself, with an answer', async () => {
    const { pair, host, tunnel } = computer();
    const phone = await pair({ scope: [{ agent: 'codex' }], write: false });
    await phone.ask('more');
    expect(await phone.ask('leave')).toEqual({});
    await until(() => phone.down === 'removed');
    expect(host().devices).toEqual([]);
    const later: SourceEvent[] = [];
    tunnel.owner((event) => later.push(event));
    expect(later.map(({ t }) => t)).toEqual(['hello']);
  });
});

describe('an identity that is lost', () => {
  it('keeps the link off and says so, at every start, until the owner starts over', async () => {
    const first = computer();
    await first.pair();
    await first.tunnel.close();
    for (const name of ['identity.json', 'identity.json.bak']) writeFileSync(join(first.home, name), '{"v":1');
    for (let start = 0; start < 2; start += 1) {
      const { ask, host, tunnel } = computer(first.home);
      const why = { why: { say: 'error.identityLost' } };
      expect(host()).toMatchObject({ away: { on: true, ok: false, ...why }, lan: { on: true, ok: false, ...why }, devices: [{ name: 'Phone' }] });
      expect(tunnel.troubles.some(({ file, what }) => file === 'identity.json' && what === 'broken')).toBe(true);
      for (const name of ['invite', 'away', 'lan']) expect(await ask(name, { on: true })).toEqual({ code: 'refused', error: { say: 'error.identityLost' } });
      expect(names(first.home).filter((name) => name.startsWith('identity') && !name.includes('.broken-'))).toEqual([]);
      await tunnel.close();
    }
  });
});

it('ends every line when it closes, and writes nothing afterwards', async () => {
  const { pair, tunnel, port, home } = computer();
  const phone = await pair();
  const at = port()!;
  await tunnel.close();
  await until(() => phone.sockets === 0 || phone.down !== undefined);
  const taken = createServer();
  await new Promise<void>((done, fail) => { taken.once('error', fail).listen(at, '127.0.0.1', done); });
  taken.close();
  rmSync(home, { recursive: true });
  mkdirSync(home);
  await new Promise((done) => setTimeout(done, 200));
  expect(names(home)).toEqual([]);
});
