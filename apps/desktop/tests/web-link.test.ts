import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Chat } from '../src/chat';
import { Denied } from '../src/access';
import { identity, type Host, type Workspace } from '../src/model';
import {
  address,
  authWindow,
  checkDigits,
  Cipher,
  newKey,
  parseTicket,
  ticket,
  visitWindow,
  type Lane,
} from '../../mobile/src/web-access/channel';
import { desktopKey, desktopChoices } from '../../mobile/src/web-access/desktop-ticket';
import { pairDesktop } from '../../mobile/src/connection/pairing/desktop-pairing';
import { joinRoom, type Guest } from '../../mobile/src/web-access/guest';
import { ask, parseComputer, reviewComputer, reviewVisits } from '../../mobile/src/web-access/phone';

// In-process opaque wire, deliberately without access to any message key.
// A real worker exercise is kept separate from this deterministic CI suite.
class Endpoint {
  peer?: Endpoint;
  readyState = 0;
  onmessage?: (event: { data: string | ArrayBuffer }) => void;
  onopen?: () => void;
  onclose?: (event: { code: number }) => void;
  constructor(readonly frames: Buffer[]) {}
  receive(data: string | ArrayBuffer) {
    if (this.readyState === 1) this.onmessage?.({ data });
  }
  send(value: string | Uint8Array) {
    const peer = this.peer;
    if (value === 'ping') return this.receive('pong');
    if (!peer || typeof value === 'string' || this.readyState !== 1) throw Error('offline');
    this.frames.push(Buffer.from(value));
    const copy = new Uint8Array(value);
    queueMicrotask(() => peer.receive(copy.buffer));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    queueMicrotask(() => {
      this.onclose?.({ code: 4000 });
      this.peer?.close();
    });
  }
}

function network() {
  const pending = new Map<string, Endpoint>();
  const frames: Buffer[] = [];
  const paths: string[] = [];
  function socket(path: string) {
    paths.push(path);
    const endpoint = new Endpoint(frames);
    const room = path.replace(/\/(desk|guest)\//, '/');
    queueMicrotask(() => {
      if (endpoint.readyState === 3) return;
      const peer = pending.get(room);
      if (peer?.readyState === 1) {
        pending.delete(room);
        peer.peer = endpoint;
        endpoint.peer = peer;
      } else pending.set(room, endpoint);
      endpoint.readyState = 1;
      endpoint.onopen?.();
      if (endpoint.peer) {
        endpoint.peer.receive('joined');
        endpoint.receive('joined');
      }
    });
    return endpoint as unknown as WebSocket;
  }
  return { socket, frames, paths };
}

const cleanup = new Set<() => void>();
afterEach(() => {
  for (const fn of cleanup) fn();
  cleanup.clear();
  vi.useRealTimers();
});
function fixture() {
  const wire = network();
  const calls: string[] = [];
  let hold: Promise<void> = Promise.resolve();
  const host: Host = {
    inventory: async () => [
      { id: 'codex', backend: 'codex', connected: true, label: 'Codex', installed: true },
    ],
    start: async () => ({ id: 'codex', backend: 'codex', label: 'Codex', connected: true, installed: true }),
    invite: async () => ({ qr: 'hidden' }),
    close: async () => {},
    call: async (_id, method, params) => {
      calls.push(method);
      if (method === 'sessions.list')
        return ['a', 'b', 'c'].map((key) => ({
          key,
          title: 'Secret-' + key,
          source: 'bridge',
          canContinue: true,
        }));
      if (method === 'chat.history') {
        await hold;
        return { key: params.sessionKey, messages: [{ role: 'assistant', text: 'private answer' }] };
      }
      if (method === 'chat.send') return { runId: 'ok' };
      return [];
    },
  };
  const chat = new Chat(host, {
    socket: wire.socket,
    pickDirectory: async () => undefined,
    openBrowser: () => {},
  });
  cleanup.add(() => chat.disconnected());
  const thread = { id: 'codex', key: 'a' };
  const scope = {
    ...thread,
    scope: identity(thread),
    connections: 0,
    additional: [identity({ ...thread, key: 'b' })],
  };
  const owner = (op: string, extra = {}) => chat.handle(chat.access.owner, { op, ...extra }, 'loopback');
  function guest(key: string, lane: Lane = 'visit') {
    const closed = vi.fn();
    let open!: (guest: Guest) => void;
    const ready = new Promise<Guest>((resolve) => {
      open = resolve;
    });
    const client = joinRoom(key, lane, { opened: open, closed }, wire.socket);
    cleanup.add(() => client.close());
    return { client, ready, closed };
  }
  async function enroll(write = false) {
    const result = (await owner('enrollPhone', { ...scope, write })) as {
      id: string;
      manual: string;
      code: string;
      image: string;
    };
    const enrollment = parseTicket(result.manual)!;
    expect(enrollment.lane).toBe('enroll');
    expect(result.image.startsWith('data:image/png;base64,')).toBe(true);
    const control = await guest(enrollment.key, 'enroll').ready;
    expect((await reviewComputer(control)).choices).toHaveLength(2);
    const saved = parseComputer({ ...(await ask(control, 'accept')), code: result.code }, Date.now())!;
    expect(saved).toBeDefined();
    expect((await control.call('accept')).status).toBe(403);
    control.close();
    const phone = await guest(saved.key, 'phone').ready;
    return { phone, id: result.id, secret: saved.key };
  }
  async function visit(write = false) {
    const key = newKey(),
      page = guest(key);
    const { id } = (await owner('webAllow', { ...scope, write, ticket: ticket('visit', key) })) as {
      id: string;
    };
    return { id, key, page, client: await page.ready };
  }
  return {
    host,
    wire,
    chat,
    owner,
    guest,
    visit,
    scope,
    thread,
    enroll,
    calls,
    hold: (wait: Promise<void>) => {
      hold = wait;
    },
  };
}

describe('public rendezvous', () => {
  it('retires a native socket whose upgrade arrives after leaving the page', () => {
    const socket = new Endpoint([]);
    socket.close = vi.fn();
    const events = { waiting: vi.fn(), opened: vi.fn(), closed: vi.fn() };
    const guest = joinRoom(newKey(), 'phone', events, () => socket as unknown as WebSocket);
    guest.close();
    socket.readyState = 1;
    socket.onopen?.();
    socket.onclose?.({ code: 4000 });
    expect(socket.close).toHaveBeenCalledTimes(2);
    expect(events.closed).toHaveBeenCalledTimes(1);
    expect(events.waiting).not.toHaveBeenCalled();
    expect(events.opened).not.toHaveBeenCalled();
  });

  it('uses strict capability tickets, separate addresses and comparison digits', () => {
    const key = newKey();
    const code = ticket('visit', key);
    expect(parseTicket(code.toLowerCase())).toEqual({ key, lane: 'visit' });
    expect(checkDigits(key)).toMatch(/^\d{6}$/);
    expect(address(key, 'visit')).not.toBe(address(key, 'phone'));
    expect(address(key, 'enroll')).toMatch(/^[a-f0-9]{64}$/);
    for (const invalid of [
      key,
      checkDigits(key),
      'CKW1-' + key,
      code.slice(0, -1),
      'https://example.com/' + code,
      code + '#',
      code.replace('CKW1', 'CKX1'),
    ])
      expect(parseTicket(invalid)).toBeUndefined();
  });
  it('binds the peer, lane, direction, handshake and sequence and rejects tampering', () => {
    const key = newKey();
    const pair = () => {
      const desk = new Cipher(key, 'visit', 'desk'),
        guest = new Cipher(key, 'visit', 'guest');
      const a = desk.hello(),
        b = guest.hello();
      desk.accept(b);
      guest.accept(a);
      return { desk, guest };
    };
    const { desk, guest } = pair();
    const data = desk.seal({ secret: 'private reply' });
    expect(guest.open(data)).toEqual({ secret: 'private reply' });
    expect(() => guest.open(data)).toThrow();
    expect(() => desk.open(data)).toThrow();
    expect(() => pair().guest.open(data)).toThrow();
    const fresh = pair();
    const bad = fresh.desk.seal({ field: 'test' });
    bad[0] ^= 1;
    expect(() => fresh.guest.open(bad)).toThrow();
    const hello = new Cipher(key, 'visit', 'desk').hello();
    for (const other of [
      new Cipher(key, 'phone', 'guest'),
      new Cipher(key, 'visit', 'desk'),
      new Cipher(newKey(), 'visit', 'guest'),
    ]) {
      other.hello();
      expect(() => other.accept(hello)).toThrow();
    }
    desk.clear();
    expect(() => desk.seal({ after: 'close' })).toThrow();
  });
  it('never exposes a local capability or sends plaintext to the wire', async () => {
    const f = fixture();
    const { client, id, key } = await f.visit();
    const workspace = (await ask(client, 'workspace')) as unknown as Workspace;
    expect(workspace.local).toBe(false);
    expect(workspace.write).toBe(false);
    expect(workspace.agents[0].sessions.map((s) => s.key).sort()).toEqual(['a', 'b']);
    expect(workspace.grants).toEqual([]);
    expect(workspace.webPhones).toBeUndefined();
    expect(JSON.stringify(workspace)).not.toContain('Secret-c');
    const status = await ask(client, 'status');
    expect(status.ready).toBe(true);
    expect(JSON.stringify(await ask(client, 'history', f.thread))).toContain('private answer');
    for (const op of [
      'request',
      'browser',
      'openOnline',
      'revoke',
      'grant',
      'offer',
      'webAllow',
      'enrollPhone',
      'approve',
      'answer',
      'abort',
      'start',
      'artifact',
      'forgetPhone',
      'findMessages',
      'pin',
      'inbox',
      'join',
    ]) {
      expect((await client.call(op, f.thread)).status).toBe(403);
    }
    expect((await client.call('history', { ...f.thread, key: 'c' })).status).toBe(403);
    expect((await client.call('send', { ...f.thread, text: 'hello', nonce: randomUUID() })).status).toBe(403);
    expect(f.calls).not.toContain('chat.send');
    expect(((await f.owner('workspace')) as Workspace).grants.find((g) => g.id === id)?.webCode).toBe(
      checkDigits(key),
    );
    const observed = f.wire.paths.join('') + Buffer.concat(f.wire.frames).toString('latin1');
    for (const value of [key, f.chat.access.owner, 'private answer', 'Secret-a', 'hello'])
      expect(observed).not.toContain(value);
  });
  it('sends only with explicit permission and never reuses an active ticket', async () => {
    const f = fixture();
    const { client, key } = await f.visit(true);
    const args = { ...f.thread, text: 'update', nonce: randomUUID() };
    expect((await ask(client, 'send', args)).status).toBe('accepted');
    expect((await client.call('send', { ...args, key: 'c' })).status).toBe(403);
    expect(f.calls.filter((m) => m === 'chat.send')).toHaveLength(1);
    await expect(f.owner('webAllow', { ...f.scope, ticket: ticket('visit', key) })).rejects.toMatchObject({
      code: 'web_busy',
    });
    await expect(f.owner('webAllow', { ...f.scope, ticket: checkDigits(key) })).rejects.toBeInstanceOf(
      Denied,
    );
    await expect(f.owner('webAllow', { ...f.scope, ticket: ticket('enroll', key) })).rejects.toBeInstanceOf(
      Denied,
    );
  });
  it('ends in-flight reads on owner removal and retires the whole set on host loss', async () => {
    const f = fixture();
    const { client, id, page } = await f.visit();
    let release!: () => void;
    f.hold(
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    const result = client.call('history', f.thread);
    const assertion = expect(result).rejects.toThrow('disconnected');
    await vi.waitFor(() => expect(f.calls).toContain('chat.history'));
    await f.owner('revoke', { grant: id });
    release();
    await assertion;
    expect(page.closed).toHaveBeenCalledTimes(1);
    const next = await f.visit();
    f.chat.disconnected('other');
    expect((await ask(next.client, 'status')).ready).toBe(true);
    f.chat.disconnected('codex');
    await vi.waitFor(() => expect(next.page.closed).toHaveBeenCalledTimes(1));
    expect(f.chat.access.list()).toHaveLength(0);
  });
  it('closes both peers at the visit deadline, without an extra owner poll', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const { page } = await f.visit();
    await vi.advanceTimersByTimeAsync(visitWindow);
    expect(page.closed).toHaveBeenCalledTimes(1);
    expect(f.chat.access.list()).toHaveLength(0);
  });
  it('expires and cancels enrollment without retaining a controller', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const request = async () => (await f.owner('enrollPhone', f.scope)) as { id: string; manual: string };
    const first = await request();
    await f.owner('cancelEnrollment', { enrollment: first.id });
    const next = await request();
    expect(next.id).not.toBe(first.id);
    const control = f.guest(parseTicket(next.manual)!.key, 'enroll');
    await control.ready;
    await vi.advanceTimersByTimeAsync(authWindow);
    expect(control.closed).toHaveBeenCalledTimes(1);
    expect(f.chat.web.list()).toEqual([]);
  });
  it('a linked phone can narrow scope and revoke its own visits, never escalate', async () => {
    const f = fixture();
    const { phone, id, secret } = await f.enroll();
    const key = newKey();
    const permit = { ticket: ticket('visit', key), picks: [1], write: false };
    for (const invalid of [
      { write: true },
      { picks: [1, 1] },
      { picks: [] },
      { picks: [-1] },
      { picks: [2] },
      { picks: [0.5] },
    ])
      expect((await phone.call('allow', { ...permit, ...invalid })).status).toBe(403);
    expect((await phone.call('workspace')).status).toBe(403);
    const own = await f.visit();
    expect((await phone.call('revoke', { id: own.id })).status).toBe(403);
    const visit = f.guest(key);
    await ask(phone, 'allow', permit);
    const state = (await ask(await visit.ready, 'workspace')) as unknown as Workspace;
    expect(state.agents[0].sessions.map((s) => s.key)).toEqual(['b']);
    expect(state.write).toBe(false);
    const live = await reviewVisits(phone);
    expect(live.visits.map((x) => x.code)).toEqual([checkDigits(key)]);
    await ask(phone, 'revoke', { id: live.visits[0].id });
    expect(visit.closed).toHaveBeenCalledTimes(1);
    expect((await reviewVisits(phone)).visits).toEqual([]);
    expect(JSON.stringify(await f.owner('workspace'))).not.toContain(secret);
    await f.owner('forgetPhone', { phone: id });
    expect(f.chat.web.list()).toEqual([]);
    expect((await ask(own.client, 'status')).ready).toBe(true);
  });
  it('unlinks from the phone and revokes related writable access', async () => {
    const f = fixture();
    const { phone } = await f.enroll(true);
    const key = newKey(),
      visit = f.guest(key);
    await ask(phone, 'allow', { ticket: ticket('visit', key), picks: [0], write: true });
    expect((await ask(await visit.ready, 'workspace')).write).toBe(true);
    await ask(phone, 'forget');
    expect(f.chat.web.list()).toEqual([]);
    expect(f.chat.access.list()).toHaveLength(0);
    expect(visit.closed).toHaveBeenCalledTimes(1);
  });
});

describe('one desktop ticket for a reviewed set of local Agents', () => {
  it('carries independent single-use invitations across the encrypted device lane only', async () => {
    const { guest, owner, host, wire, chat } = fixture();
    host.inventory = async () => [
      { id: 'codex', backend: 'codex', installed: true, connected: true, label: 'Codex' },
      { id: 'pi:project', backend: 'pi', installed: true, connected: true, label: 'Pi', project: 'work' },
    ];
    const issued: string[] = [];
    host.invite = async id => {
      issued.push(id);
      const backend = id === 'codex' ? 'codex' : 'pi';
      return { qr: JSON.stringify({ k: 'cp', v: 2, b: backend, g: 'fixture', a: 'temporary-access',
        s: 'https://' + backend + '-registry.clawket.ai' }) };
    };
    const info = await owner('desktopPair', { ids: ['codex', 'pi:project'], connections: 0 }) as {
      manual: string; id: string; image: string; code: string;
    };
    expect(parseTicket(info.manual)).toBeUndefined();
    const key = desktopKey(info.manual)!;
    expect(info.code).toEqual(checkDigits(key));
    expect(info.image.startsWith('data:image/png;base64,')).toBe(true);
    const room = await guest(key, 'enroll').ready;
    expect((await room.call('desktop.invite', { index: 0 })).status).toBe(403);
    const choices = await desktopChoices(room, key);
    expect(choices).toEqual([{ backend: 'codex', title: '' }, { backend: 'pi', title: 'work' }]);
    expect(issued).toEqual([]);
    for (const op of ['accept', 'workspace', 'send', 'desktop.list', 'allow'])
      expect((await room.call(op)).status).toBe(403);
    expect((await room.call('desktop.invite', { index: 2 })).status).toBe(403);
    const connect = vi.fn(async () => 'online' as const);
    await pairDesktop({ room, choices, selected: [0, 1], current: () => true, allowed: () => true,
      pro: () => true, progress: vi.fn(), connect });
    expect(issued).toEqual(['codex', 'pi:project']);
    expect(connect).toHaveBeenCalledTimes(2);
    expect((await room.call('desktop.invite', { index: 1 })).status).toBe(403);
    expect(chat.web.list()).toEqual([]);
    expect(chat.access.list()).toEqual([]);
    expect(Buffer.concat(wire.frames).toString()).not.toContain('temporary-access');
    expect(wire.paths.join('')).not.toContain(key);
    await owner('cancelDesktopPair', { pairing: info.id });
    await expect(room.call('desktop.invite', { index: 0 })).rejects.toThrow();
  });

  it('rejects stale, duplicate, unselected or guest scopes and retires pending delivery on disconnect', async () => {
    const { owner, guest, chat, host, visit } = fixture();
    for (const ids of [[], ['codex', 'codex'], ['unknown'], ['peer-1']])
      await expect(owner('desktopPair', { ids, connections: 0 })).rejects.toThrow(Denied);
    await expect(owner('desktopPair', { ids: ['codex'], connections: 1 })).rejects.toThrow(Denied);
    const { client } = await visit();
    expect((await client.call('desktopPair', { ids: ['codex'], connections: 0 })).status).toBe(403);
    const { manual } = await owner('desktopPair', { ids: ['codex'], connections: 0 }) as { manual: string };
    const key = desktopKey(manual)!;
    const room = await guest(key, 'enroll').ready;
    await desktopChoices(room, key);
    host.invite = async () => {
      chat.disconnected('codex');
      return { qr: 'retired' };
    };
    await expect(room.call('desktop.invite', { index: 0 })).rejects.toThrow();
  });
});

it('binds a computer to current connected Agents without admitting owner RPC or static thread widening', async () => {
  const f = fixture();
  const key = newKey();
  const browser = f.guest(key);
  const grant = await f.owner('webComputer', { ticket: ticket('visit',key), write:true }) as {id:string};
  const guest = await browser.ready;
  const first = await ask(guest,'workspace') as unknown as Workspace;
  expect(first.agents[0].sessions).toHaveLength(3);
  expect(first.computer).toBe(true);
  expect(first.write).toBe(true);
  expect(first.agents[0].create).toBe(true);
  expect(first.trusted).toBeUndefined();
  expect((await guest.call('invite',f.thread)).status).toBe(403);
  expect((await guest.call('autoConnect',{enabled:true})).status).toBe(403);
  const extra = {...first.agents[0], id:'codex:additional'};
  f.host.inventory = async () => [extra];
  f.chat.disconnected('codex');
  expect((await guest.call('history',f.thread)).status).toBe(403);
  const second = await ask(guest,'workspace') as unknown as Workspace;
  expect(second.agents.map(a => a.id)).toEqual([extra.id]);
  await f.owner('revoke',{grant:grant.id});
  await expect(guest.call('workspace')).rejects.toThrow();
});

it('scopes reconnect markers to each writable computer visit and visible Agent', async () => {
  const f = fixture();
  async function computer(write: boolean) {
    const key = newKey();
    const browser = f.guest(key);
    await f.owner('webComputer', { ticket: ticket('visit', key), write });
    return browser.ready;
  }
  const workspace = async (visitor: Guest) => (await ask(visitor, 'workspace')) as unknown as Workspace;
  const a = await computer(true);
  const b = await computer(true);
  const locked = await computer(false);
  const limited = await f.visit(true);
  const view = await workspace(a);
  const epoch = view.agents[0].epoch;
  expect(Number.isSafeInteger(epoch)).toBe(true);
  expect(view.connections).toBeUndefined();
  expect((await workspace(locked)).agents[0].epoch).toBeUndefined();
  expect((await workspace(limited.client)).agents[0].epoch).toBeUndefined();
  expect((await workspace(b)).agents[0].epoch).not.toBe(epoch);
  expect((await b.call('history', { ...f.thread, epoch })).status).toBe(403);
  f.chat.disconnected('other');
  expect((await workspace(a)).agents[0].epoch).toBe(epoch);
  expect((await a.call('history', { ...f.thread, epoch })).status).toBe(200);
  f.chat.disconnected('codex');
  const previous = { ...f.thread, epoch, nonce: randomUUID(), text: 'earlier draft' };
  expect((await a.call('send', previous)).status).toBe(403);
  expect(f.calls).not.toContain('chat.send');
  const current = (await workspace(a)).agents[0].epoch;
  expect(current).not.toBe(epoch);
  expect((await a.call('history', { ...f.thread, epoch: current })).status).toBe(200);
  expect((await a.call('history', f.thread)).status).toBe(200);
});

it('refuses an old queue action or receipt after the same visible conversation reconnects', async () => {
  const f = fixture();
  const call = f.host.call;
  const queued: string[] = [];
  f.host.call = async (id, op, params) => {
    if (op === 'health') return { sessionQueue: 1 };
    if (op === 'sessions.list') return [{
      key: f.thread.key, source: 'native', canContinue: false, canQueue: true, continuationBlockedReason: 'in_use',
    }];
    if (op === 'chat.queue' || op === 'chat.queueReceipt') {
      queued.push(op);
      return { status: 'queued' };
    }
    return call(id, op, params);
  };
  const key = newKey();
  const browser = f.guest(key);
  await f.owner('webComputer', { ticket: ticket('visit', key), write: true });
  const guest = await browser.ready;
  const read = async () => (await ask(guest, 'workspace')) as unknown as Workspace;
  const epoch = (await read()).agents[0].epoch;
  const old = { ...f.thread, epoch, nonce: randomUUID(), text: 'queue once' };
  expect((await ask(guest, 'queue', old)).status).toBe('queued');
  expect((await read()).agents[0].epoch).toBe(epoch);
  f.chat.disconnected('codex');
  expect((await guest.call('receipt', { ...old, queue: true })).status).toBe(403);
  expect((await guest.call('queue', { ...old, nonce: randomUUID() })).status).toBe(403);
  expect((await read()).agents[0].epoch).not.toBe(epoch);
  expect(queued).toEqual(['chat.queue']);
});

it('tells a writable visit why the Bridge refused, without the error text', async () => {
  const f = fixture();
  const call = f.host.call;
  let failure: object = Object.assign(Error('/Users/private'), { code: 'send_in_use' });
  let sends = 0;
  f.host.call = async (id, op, params) => {
    if (op !== 'chat.send') return call(id, op, params);
    sends++;
    throw failure;
  };
  const write = await f.visit(true);
  const read = await f.visit();
  const message = () => ({ ...f.thread, nonce: randomUUID(), text: 'hello' });
  expect(await write.client.call('send', message())).toEqual({ status: 409, data: { error: 'send_in_use' } });
  expect(await read.client.call('send', message())).toEqual({ status: 403, data: { error: 'unavailable' } });
  expect(sends).toBe(1);
  failure = Error('/Users/private');
  expect(await write.client.call('send', message())).toEqual({ status: 409, data: { error: 'unavailable' } });
});

it('keeps an ordinary limited visit unable to request future access', async () => {
  const {client} = await fixture().visit(true);
  for (const op of ['remember','webComputer','desktop.follow','desktop.invite']) {
    expect((await client.call(op)).status).toBe(403);
  }
});
