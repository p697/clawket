// The 4.0 engine and a 4.0 device through the real relay code, which runs on this computer.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceEvent } from '@clawket/inbox';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { startRelay } from '../../apps/link-worker/test/relay';
import type { Gate } from '../../packages/engine/src/gate';
import { Tunnel } from '../../packages/engine/src/tunnel';
import { FakeHub } from '../../packages/engine/test/hub';
import { Phone, RELAY, read } from '../../packages/engine/test/phone';

let relay: Awaited<ReturnType<typeof startRelay>>;
beforeAll(async () => { relay = await startRelay(); });
afterAll(async () => { await relay?.stop(); });

const open: { close(): unknown }[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const one of open.splice(0).reverse()) await one.close();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
const until = <T>(what: () => T): Promise<NonNullable<T>> => vi.waitFor(() => {
  const found = what();
  if (!found) throw new Error(`Never: ${what.toString()}`);
  return found;
}, { timeout: 30_000, interval: 20 });

function folder(): string {
  const home = mkdtempSync(join(tmpdir(), 'clawket-engine-link-'));
  homes.push(home);
  return home;
}

function computer(home = folder()) {
  const hub = new FakeHub();
  // Without a local address everything has to go through the relay.
  const tunnel = new Tunnel({ home, hub, relay: { origin: relay.url, as: { origin: RELAY } }, addresses: async () => [], proxy: async () => undefined });
  open.push(tunnel);
  const told: SourceEvent[] = [];
  const owner: Gate = tunnel.owner((event) => told.push(event));
  const ask = async (name: string, params: object = {}): Promise<any> => {
    const answer = await owner.request(name, params);
    if (!answer.ok) throw new Error(`${name}: ${JSON.stringify(answer)}`);
    return answer.json;
  };
  const away = () => told.map((event) => (event.t === 'hello' || event.t === 'host' ? event.host.away : undefined)).filter(Boolean).at(-1)!;
  return { home, hub, tunnel, ask, away };
}
function phone(...[invite, self]: [ConstructorParameters<typeof Phone>[0], Phone['self']?]): Phone {
  const one = new Phone(invite, { relay: relay.url }, self);
  open.push(one);
  return one;
}

describe('an engine and a phone that meet only in the room', () => {
  it('pair, work and part, and the relay learns nothing of it', async () => {
    const { ask, hub } = computer();
    const invite = read((await ask('invite', { scope: [{ agent: 'codex' }] })).url);
    expect(invite.near).toEqual([]);
    const paired = phone(invite);
    await until(() => paired.hello);
    expect(paired.events.find(({ t }) => t === 'up')).toEqual({ t: 'up', way: 'far' });
    expect(paired.hello.me).toMatchObject({ owner: false, write: true, limited: true });
    expect(await paired.ask('rename', { key: 'codex:app', title: 'A title only we know' })).toEqual({ did: 'rename' });
    expect(await paired.ask('conv', { key: 'claude-code:app' })).toMatchObject({ code: 'gone' });
    // Many frames, so that the numbers in front of them have to be right.
    expect((await paired.ask('bytes', { ref: 'x@codex:app' })).length).toBe(400_000);
    hub.tell({ t: 'touch', key: 'codex:app' });
    await until(() => paired.said.some(({ t }) => t === 'touch'));

    const thief = phone(invite);
    await until(() => thief.down === 'stranger');
    expect(thief.said).toEqual([]);

    await ask('device', { id: paired.hello.me.id, remove: true });
    await until(() => paired.down === 'removed');
    expect(relay.output()).not.toMatch(/title only we know|codex/);
  });

  it('find each other again after either was away', async () => {
    const first = computer();
    const invite = read((await first.ask('invite')).url);
    const paired = phone(invite);
    await until(() => paired.hello);
    const hellos = () => paired.said.filter(({ t }) => t === 'hello').length;

    expect(await first.ask('away', { on: false })).toMatchObject({ away: { on: false, ok: false } });
    await until(() => paired.down === 'away');
    await first.ask('away', { on: true });
    await until(() => hellos() === 2 && paired.down === undefined);

    await first.tunnel.close();
    await until(() => paired.down === 'away');
    const second = computer(first.home);
    await until(() => hellos() === 3);
    expect(await paired.ask('conv', { key: 'codex:app' })).toMatchObject({ key: 'codex:app' });
    expect(second.hub.asked).toHaveLength(1);
  });

  it('stay together when another copy of the computer appears, which stops one of the two', async () => {
    const first = computer();
    await first.ask('invite');
    await until(() => first.away().ok);
    const copy = folder();
    cpSync(first.home, copy, { recursive: true });
    const second = computer(copy);
    const stopped = await until(() => [first, second].find((one) => one.away().why));
    expect(stopped.away()).toEqual({ on: true, ok: false, why: { say: 'error.otherCopy' } });
    const other = stopped === first ? second : first;
    await until(() => other.away().ok);
    await new Promise((done) => setTimeout(done, 3000));
    expect(other.away()).toEqual({ on: true, ok: true });
    expect(stopped.away().ok).toBe(false);
  });
});
