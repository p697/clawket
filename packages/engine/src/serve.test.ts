import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, join } from 'node:path';
import { Refused, type SourceEvent } from '@clawket/inbox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBackend } from '../test/fake-backend';
import { names, temporaryHome } from '../test/home';
import { NEAR, Phone, RELAY, listenHere, read } from '../test/phone';
import { KeyPair, pairingFingerprint, toBase64Url } from '@clawket/link';
import { call, reach } from './loopback';
import { attach, bridgeLink, type Client } from './client';
import { listen } from './owner/endpoint';
import { serve, type ServeParts } from './serve';
import { startEngine, type Engine } from './start';
import { Receipts } from './store/receipts';

const open: (() => unknown)[] = [];
beforeEach(() => {
  listenHere();
  vi.stubEnv('CLAWKET_ENGINE_PORT', '0');
});
afterEach(async () => {
  for (const close of open.splice(0).reverse()) await close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const nonce = (text: string): string => `nonce-${text}`.padEnd(20, '-');
const why = async (work: Promise<unknown>): Promise<string> => {
  try {
    return `answered ${JSON.stringify(await work)}`;
  } catch (error) {
    return error instanceof Refused ? error.why.say : String(error);
  }
};
const until = <T>(what: () => T): Promise<NonNullable<T>> => vi.waitFor(() => {
  const found = what();
  if (!found) throw new Error(`Never: ${what.toString()}`);
  return found;
}, { timeout: 8000, interval: 10 });

/** A whole engine over two Agents that the test plays: its real files, its real sockets, no relay. */
async function engine(more: Partial<ServeParts> & { home?: string; version?: string } = {}) {
  const { home = join(temporaryHome(), 'engine'), version = '1.0.0', ...parts } = more;
  const user = join(home, '..');
  const work = join(user, 'work');
  mkdirSync(work, { recursive: true });
  const [codex, pi] = [new FakeBackend(), new FakeBackend({ agent: 'pi' })];
  codex.row('a', { folder: work, nativeId: 'inside-thread' });
  codex.row('b', { nativeId: 'other-thread' });
  pi.row('c', { folder: work });
  const logged: unknown[] = [];
  const running = (await startEngine({
    home, by: 'terminal', version,
    serve: (opened) => serve(opened, {
      backends: [codex, pi], user,
      places: { of: (folder) => ({ id: basename(folder), name: basename(folder), path: folder, root: folder }) },
      relay: { origin: 'http://127.0.0.1:1', as: { origin: RELAY } }, addresses: async () => [NEAR], proxy: async () => undefined,
      log: (event) => logged.push(event), ...parts,
    }),
  }))!;
  open.push(() => running.stop());
  const window = async (): Promise<{ client: Client; events: SourceEvent[] }> => {
    const client = (await attach(home))!;
    open.push(() => client.close());
    const events: SourceEvent[] = [];
    client.front(true);
    client.on((event) => events.push(event));
    await until(() => events.some(({ t }) => t === 'hello'));
    return { client, events };
  };
  const phone = async (client: Client, rights: object = {}): Promise<Phone> => {
    const { url } = await client.ask('invite', rights);
    const invite = read(url);
    const one = new Phone(invite, { port: invite.near[0]!.port });
    open.push(() => one.close());
    await until(() => one.hello);
    return one;
  };
  return { home, user, work, codex, pi, logged, running, window, phone };
}
const of = <T extends SourceEvent['t']>(events: readonly SourceEvent[], t: T) => events.filter((event): event is Extract<SourceEvent, { t: T }> => event.t === t);

describe('a whole engine', () => {
  it('shows its conversations to a window and carries a message to an Agent and back', async () => {
    const { codex, window } = await engine();
    const { client, events } = await window();
    await until(() => of(events, 'hello')[0]!.items.length === 3 || of(events, 'items').length || of(events, 'item').length >= 3);
    expect(of(events, 'hello')[0]).toMatchObject({ me: { id: 'here', owner: true, write: true }, host: { version: '1.0.0', can: { files: true, upload: true, conv: true } } });
    client.view('codex:a');
    expect((await client.ask('conv', { key: 'codex:a' })).turns).toEqual([]);
    expect(await client.ask('send', { key: 'codex:a', text: 'Hello', nonce: nonce('one') })).toEqual({ to: 'sent' });
    codex.finish('a', 'Good day.');
    await until(() => of(events, 'conv').some(({ conv }) => conv.turns.at(-1)?.reply[0]?.text === 'Good day.'));
    expect(await client.ask('send', { key: 'codex:a', text: 'Hello', nonce: nonce('one') })).toEqual({ to: 'sent' });
    expect(codex.got).toHaveLength(1);
  });

  it('takes a file from a window to the Agent, and one of the Agent to the window', async () => {
    const { codex, home, window, work } = await engine();
    const { client } = await window();
    const data = Buffer.from('some words');
    for (const at of [0, 4, 8]) {
      const part = data.subarray(at, at + 4);
      expect(await client.ask('upload', { id: 'one', name: 'a.txt', mime: 'text/plain', size: 10, at, data: part.toString('base64') })).toEqual({ have: at + part.length });
    }
    const files = [{ name: 'a.txt', mime: 'text/plain', upload: 'one' }];
    expect(await client.ask('send', { key: 'codex:a', text: 'Read it', files, nonce: nonce('file') })).toEqual({ to: 'sent' });
    expect(codex.got).toMatchObject([{ text: 'Read it', files: 1 }]);
    expect(await why(client.ask('send', { key: 'codex:b', text: 'Read it', files: [{ ...files[0]!, upload: 'two' }], nonce: nonce('gone') }))).toBe('error.uploadGone');

    writeFileSync(join(work, 'report.md'), '# Report');
    codex.finish('a', 'See [the report](report.md) and [a key](../engine/owner.token).');
    const links = await vi.waitFor(async () => {
      const { turns } = await client.ask('conv', { key: 'codex:a' });
      expect(turns.at(-1)!.reply).toHaveLength(1);
      return turns.at(-1)!.reply[0]!.links!;
    });
    expect(links['../engine/owner.token']).toEqual({ name: 'owner.token', image: false, gone: 'secret' });
    const { ref } = links['report.md']!;
    expect(await client.bytes(ref!)).toEqual({ data: Buffer.from('# Report'), mime: 'text/plain', name: 'report.md', size: 8 });
    expect((await client.bytes(ref!, { at: 2, n: 3 })).data).toEqual(Buffer.from('Rep'));
    writeFileSync(join(work, 'report.md'), '# Another');
    expect(await why(client.bytes(ref!))).toBe('file.changed');
    expect(names(home)).toContain('uploads');
  });

  it('gives a phone what it may have, at once and no longer than it may', async () => {
    const { codex, pi, window, phone, work } = await engine();
    writeFileSync(join(work, 'one.txt'), 'words');
    for (const [backend, session] of [[codex, 'a'], [codex, 'b'], [pi, 'c']] as const) {
      backend.write(session, 'user', 'go');
      backend.write(session, 'assistant', `[one](${join(work, 'one.txt').replaceAll('\\', '/')})`);
    }
    const { client, events } = await window();
    const refs = Object.fromEntries(await Promise.all(['codex:a', 'codex:b', 'pi:c'].map(async (key) =>
      [key, Object.values((await client.ask('conv', { key })).turns[0]!.reply[0]!.links!)[0]!.ref!] as const)));
    expect(new Set(Object.values(refs)).size).toBe(3);

    const limited = await phone(client, { write: true, scope: [{ agent: 'codex', roots: [work] }] });
    expect(limited.hello).toMatchObject({ me: { owner: false, write: true, limited: true } });
    expect(limited.hello.items.map(({ key }) => key)).toEqual(['codex:a']);
    expect(limited.hello.host.agents.map(({ id }) => id)).toEqual(['codex']);
    const { id } = limited.hello.host.devices[0]!;
    const read = async (key: string) => limited.channel.request('bytes', { ref: refs[key], at: 0, n: 9 });
    expect(await read('codex:a')).toMatchObject({ ok: true, name: 'one.txt', size: 5 });
    for (const key of ['codex:b', 'pi:c']) {
      expect(await read(key), key).toMatchObject({ ok: false, code: 'gone', error: { say: 'file.gone' } });
      expect(await limited.ask('conv', { key }), key).toMatchObject({ code: 'gone', error: { say: 'route.gone' } });
      expect(await limited.ask('send', { key, text: 'x', nonce: nonce(key) }), key).toMatchObject({ code: 'gone' });
    }
    expect(await limited.ask('show', { ref: refs['codex:a'], how: 'open' })).toMatchObject({ code: 'forbidden', error: { say: 'error.ownerOnly' } });
    expect(await limited.ask('retire', { version: '9.0.0', when: 'now' })).toMatchObject({ code: 'forbidden' });

    // Removed while the engine asks whether the conversation is free: nothing of it reaches the Agent.
    let ask = () => {};
    codex.before.stand = () => new Promise<void>((resolve) => { ask = resolve; });
    const sending = limited.channel.request('send', { key: 'codex:a', text: 'too late', nonce: nonce('late') });
    await until(() => codex.contacts.includes('stand'));
    await client.ask('device', { id, remove: true });
    ask();
    await sending;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(codex.got).toEqual([]);
    expect(await limited.channel.request('conv', { key: 'codex:a' })).toMatchObject({ ok: false });
    expect(of(events, 'joined')).toHaveLength(1);
  });
});

describe('the end of an engine', () => {
  it('lets the answers out, stops its Agents and listens to nobody before the folder is free', async () => {
    const { codex, home, running, window, phone } = await engine();
    const { client, events } = await window();
    const linked = await phone(client);
    const order: string[] = [];
    codex.before.send = async () => {
      await new Promise((resolve) => setTimeout(resolve, 300));
      order.push('sent');
    };
    codex.stop = async () => {
      order.push(`agents, ${names(home).includes('owner.lock') ? 'locked' : 'free'}`);
      // Nothing of this engine answers any more.
      order.push(await why(client.ask('conv', { key: 'codex:a' })));
    };
    const first = client.ask('send', { key: 'codex:a', text: 'one', nonce: nonce('one') });
    const other = linked.ask('send', { key: 'codex:b', text: 'two', nonce: nonce('two') });
    await until(() => codex.contacts.filter((what) => what === 'send').length === 2);
    const stopped = running.stop();
    expect(await why(client.ask('send', { key: 'codex:a', text: 'new', nonce: nonce('new') }))).toBe('error.offline');
    expect(await linked.ask('stop', { key: 'codex:b' })).toMatchObject({ code: 'offline' });
    expect(await linked.ask('invite')).toMatchObject({ code: 'forbidden' });
    expect(await why(client.ask('lan', { on: false }))).toBe('error.offline');
    expect([await first, await other]).toEqual([{ to: 'sent' }, { to: 'sent' }]);
    await stopped;
    expect(order).toEqual(['sent', 'sent', 'agents, locked', 'error.offline']);
    await until(() => events.at(-1)!.t === 'down');
    await until(() => linked.down);
    expect(new Receipts(home).fate({ device: 'here', nonce: nonce('one') })).toMatchObject({ state: 'done', to: 'sent' });
    expect(codex.got.map(({ text }) => text).sort()).toEqual(['one', 'two']);
  });

  it('has closed its ways and asked its Agents to stop before the folder is free, also when an answer never comes', async () => {
    const { codex, home, pi, running, window, phone } = await engine();
    const { client } = await window();
    const linked = await phone(client);
    const { port } = JSON.parse(readFileSync(join(home, 'endpoint.json'), 'utf8')) as { port: number };
    const isLocked = () => names(home).includes('owner.lock');
    let arrive = () => {};
    codex.before.send = () => new Promise<void>((resolve) => { arrive = resolve; });
    // Neither does the end of an Agent.
    pi.stop = () => new Promise(() => {});
    const order: string[] = [];
    codex.stop = async () => {
      order.push(`agents, ${isLocked() ? 'locked' : 'free'}`);
      order.push(await fetch(`http://127.0.0.1:${port}/v1/info`).then(({ status }) => `answered ${status}`, () => 'nobody listens'));
      await until(() => linked.down);
      order.push(`phone is told, ${isLocked() ? 'locked' : 'free'}`);
    };
    const lost = why(client.ask('send', { key: 'codex:a', text: 'slow', nonce: nonce('slow') }));
    await until(() => codex.contacts.includes('send'));
    const began = performance.now();
    await running.stop();
    const took = Math.round(performance.now() - began);
    expect(order).toEqual(['agents, locked', 'nobody listens', 'phone is told, locked']);
    expect(isLocked()).toBe(false);
    expect(await lost).toBe('answered {"to":"unsure"}');
    // Shorter than a starter waits for an engine that is silent.
    expect(took).toBeLessThan(15_000);
    const before = readFileSync(join(home, 'receipts.json'), 'utf8');
    arrive();
    await until(() => codex.got.length === 1);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(readFileSync(join(home, 'receipts.json'), 'utf8')).toBe(before);
    expect(new Receipts(home).fate({ device: 'here', nonce: nonce('slow') })).toMatchObject({ state: 'started' });
    console.log(`The end took ${took} ms with a send and an Agent that hang`);
  });

  it('comes at once for a newer engine when nothing runs, and not before that', async () => {
    const first = await engine();
    const { client, events } = await first.window();
    await until(() => of(events, 'item').length || of(events, 'items').length || of(events, 'hello')[0]!.items.length);
    await client.ask('send', { key: 'codex:a', text: 'long', nonce: nonce('long') });
    expect(await why(client.ask('retire', { version: '0.9.0', when: 'idle' }))).toBe('error.unsupported');
    expect(await client.ask('retire', { version: '1.1.0', when: 'idle' })).toEqual({ turns: 1 });
    first.codex.finish('a');
    const [second] = await Promise.all([engine({ home: first.home, version: '1.1.0' }), first.running.ended]);
    expect(second.running.info.version).toBe('1.1.0');
    await until(() => of(events, 'hello').at(-1)!.host.version === '1.1.0');
    expect(await second.window().then(({ client: next }) => next.ask('fate', { nonces: [nonce('long')] }))).toMatchObject({ [nonce('long')]: { state: 'done', to: 'sent' } });
  });

  it('leaves nothing behind when it cannot listen', async () => {
    const taken = createServer();
    const port = await listen(taken, { CLAWKET_ENGINE_PORT: '0' });
    open.push(() => taken.close());
    vi.stubEnv('CLAWKET_ENGINE_PORT', String(port));
    const home = join(temporaryHome(), 'engine');
    let failed: unknown;
    await engine({ home }).catch((error: unknown) => { failed = error; });
    expect(failed).toMatchObject({ code: 'EADDRINUSE' });
    expect(names(home)).not.toContain('owner.lock');
    vi.stubEnv('CLAWKET_ENGINE_PORT', '0');
    const next: Engine = (await engine({ home })).running;
    expect(next.info.version).toBe('1.0.0');
  });
});

it('upgrades a saved project on a real link, never exchanges a code or broadens the grant and remembers removal', async () => {
  const { home, work, window } = await engine();
  const { client } = await window();
  const fp = pairingFingerprint('codex', 'relay', 'saved-pair')!;
  const moves = [{ key: 'bridge-key', nativeId: 'inside-thread' }];
  const pairing = { agent: 'codex' as const, fp, write: true, project: work, moves };
  const self = KeyPair.create();
  const phone = { v: 1 as const, key: toBase64Url(self.pub), name: 'Phone', kind: 'phone' as const };
  expect(await bridgeLink(pairing, phone, home)).toEqual({ ok: false, reason: 'not_ready' });
  const offered = await bridgeLink(pairing, undefined, home);
  if (!('room' in offered)) throw new Error('No offer');
  expect(offered).not.toHaveProperty('code');
  for (const nativeId of ['missing', 'other-thread']) {
    expect(await bridgeLink({ ...pairing, moves: [...moves, { key: 'another', nativeId }] }, phone, home))
      .toEqual({ ok: false, reason: 'limited' });
  }
  expect(await bridgeLink({ ...pairing, moves: Array(200).fill({ key: 'x'.repeat(60), nativeId: 'n' }) }, phone, home))
    .toEqual({ ok: false, reason: 'limited' });
  const result = await bridgeLink(pairing, phone, home);
  expect(result).toMatchObject({ ok: true, scope: [{ agent: 'codex', roots: [work] }], write: true });
  expect(await bridgeLink(pairing, phone, home)).toEqual(result);
  const linked = new Phone({ pub: offered.key, room: offered.room }, { port: offered.near[0]!.port }, self);
  open.push(() => linked.close());
  const hello = await until(() => linked.hello);
  expect(hello.host.replaces).toEqual([{ agent: 'codex', fp }]);
  expect(hello.host.agents.map(row => row.id)).toEqual(['codex']);
  expect(hello.host.devices).toHaveLength(1);
  expect(hello.items).toMatchObject([{ key: 'codex:a', was: [fp + '/bridge-key'] }]);
  expect(JSON.stringify(hello)).not.toContain('inside-thread');
  expect((await client.ask('conv', { key: 'codex:a' })).item.was).toBeUndefined();
  const changed = { ...pairing, moves: [{ key: 'bridge-key', nativeId: 'missing' }] };
  expect(await bridgeLink(changed, phone, home)).toEqual({ ok: false, reason: 'limited' });
  await until(() => linked.hello.host.replaces?.length === 0);
  expect(linked.hello.items[0]?.was).toBeUndefined();
  expect(await bridgeLink(pairing, phone, home)).toEqual(result);
  await until(() => linked.hello.items[0]?.was?.[0] === fp + '/bridge-key');
  await client.ask('device', { id: hello.me.id, scope: [{ agent: 'codex', roots: [join(work, 'elsewhere')] }] });
  await until(() => linked.hello.host.replaces?.length === 0);
  await client.ask('device', { id: hello.me.id, scope: [{ agent: 'codex', roots: [work] }] });
  await until(() => linked.hello.host.replaces?.length === 1);
  await client.ask('device', { id: hello.me.id, write: false });
  await until(() => !linked.hello.me.write && linked.hello.host.replaces?.length === 0);
  expect(linked.hello.items[0]?.was).toBeUndefined();
  expect(await bridgeLink(pairing, phone, home)).toMatchObject({ ok: true, write: false });
  await client.ask('device', { id: hello.me.id, remove: true });
  expect(await bridgeLink(pairing, phone, home)).toEqual({ ok: false, reason: 'removed' });
  expect(await bridgeLink(pairing, { ...phone, key: toBase64Url(KeyPair.create().pub) }, home)).toEqual({ ok: false, reason: 'removed' });
});

it('keeps an upgraded OpenClaw writer without approvals in sync with the owner over a real link', async () => {
  const endpoint = 'ws://127.0.0.1:18789';
  const agent = 'openclaw';
  const claw = Object.assign(new FakeBackend({ agent }), { endpoint });
  claw.row('main', { main: true });
  const { home, window } = await engine({ backends: [claw] });
  const { client } = await window();
  const pairing = { agent, endpoint, fp: pairingFingerprint(agent, 'relay', 'saved')!, write: true, approve: false } as const;
  const offer = await bridgeLink(pairing, undefined, home);
  if (!('room' in offer)) throw new Error('No offer');
  const self = KeyPair.create();
  const phone = { v: 1, kind: 'phone', name: 'Phone', key: toBase64Url(self.pub) } as const;
  expect(await bridgeLink(pairing, phone, home)).toMatchObject({ ok: true, write: true });
  const linked = new Phone({ pub: offer.key, room: offer.room }, { port: offer.near[0]!.port }, self);
  open.push(() => linked.close());
  const key = 'openclaw:main';
  await until(() => linked.hello?.items.some((item) => item.key === key));
  expect(await linked.ask('send', { key, text: 'Move?', nonce: nonce('move') })).toEqual({ to: 'sent' });
  claw.asks('main', { id: 'a', type: 'approval', kind: 'file', title: 'Move?', picks: ['once', 'deny'] });
  const ask = await until(() => linked.said.find((event) => event.t === 'asks' && event.asks.length));
  expect(ask.asks).toMatchObject([{ id: 'a', viewOnly: true }]);
  expect(await linked.ask('conv', { key })).toMatchObject({ asks: ask.asks });
  expect(await linked.ask('answer', { key, id: 'a', pick: 'once', nonce: nonce('phone') })).toMatchObject({ code: 'forbidden' });
  expect((await client.ask('conv', { key })).asks[0]).not.toHaveProperty('viewOnly');
  await client.ask('answer', { key, id: 'a', pick: 'deny', nonce: nonce('owner') });
  await until(() => linked.said.filter((event) => event.t === 'asks').at(-1)?.asks.length === 0);
  expect(claw.contacts.filter((name) => name === 'answer')).toHaveLength(1);
});

it('keeps the Bridge token separate from the owner and refuses an absent Pi grant', async () => {
  const { home } = await engine();
  const owner = (await reach(home))!;
  const bridge = { ...owner, token: readFileSync(join(home, 'bridge.token'), 'utf8') };
  expect(bridge.token).not.toEqual(owner.token);
  expect((await call(bridge, '/v1/info', { patience: 500 })).status).toBe(401);
  const request = { patience: 500, body: { pairing: { agent: 'pi', write: true, fp: pairingFingerprint('pi', 'relay', 'saved') } } };
  expect((await call(owner, '/internal/link/offer', request)).status).toBe(401);
  expect((await call(bridge, '/internal/link/offer', request)).status).toBe(400);
  expect((await call(bridge, '/internal/link/join', request)).status).toBe(400);
});
