import type { Client } from '@clawket/engine/client';
import { Refused, type Bytes, type FromHost, type SourceEvent } from '@clawket/inbox';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineSession } from '../src/engine-session';

const TOKEN = 'owner-token-of-the-engine';
const film = Buffer.from(Array.from({ length: 5_000 }, (_, index) => index % 251));

function engine() {
  const said: string[] = [];
  const state = { listener: undefined as ((event: SourceEvent) => void) | undefined, isGone: false };
  const client = {
    info: { nonce: TOKEN, api: 1, version: '4.0.0', by: 'desktop' },
    ask: async (name: string, params: unknown) => {
      said.push(`ask ${name} ${JSON.stringify(params)}`);
      if (name === 'stop') throw new Refused({ say: 'error.finishFirst' });
      if (name === 'conv') throw Object.assign(new Error(`${TOKEN} at 127.0.0.1:4417`), { port: 4417 });
      return { done: true };
    },
    bytes: async (ref: string, part?: { at: number; n: number } | 'small'): Promise<Bytes> => {
      said.push(`bytes ${ref} ${JSON.stringify(part)}`);
      if (ref === 'gone' || state.isGone) throw new Refused({ say: 'file.gone' });
      const data = part === 'small' ? film.subarray(0, 5) : part ? film.subarray(part.at, part.at + Math.min(part.n, 2_000)) : film;
      return { data, mime: ref === 'page' ? 'text/html' : 'video/mp4', name: 'a.mp4', size: film.length };
    },
    view: (key?: string) => said.push(`view ${key}`),
    front: (on: boolean) => said.push(`front ${on}`),
    on: (listener: (event: SourceEvent) => void) => {
      said.push('on');
      state.listener = listener;
      return () => { said.push('off'); state.listener = undefined; };
    },
    close: () => said.push('close'),
  } as unknown as Client;
  return { client, said, state };
}
const open: EngineSession[] = [];
afterEach(() => {
  open.splice(0).forEach((session) => session.close());
  vi.useRealTimers();
});
function world(attach?: () => Promise<Client>) {
  const one = engine();
  const sent: Extract<FromHost, { t: 'source' }>[] = [];
  const attached = vi.fn(attach ?? (async () => one.client));
  const session = new EngineSession({ source: 'desk', attach: attached, send: (message) => sent.push(message) });
  open.push(session);
  return { ...one, sent, attached, session };
}
const media = (session: EngineSession, query: string, range?: string, method = 'GET') =>
  session.media(new Request(`https://ui/media?${query}`, { method, headers: range ? { range } : {} }));

describe('a window of the desktop app', () => {
  it('hears its engine from the start on, and says where it looks', async () => {
    const { attached, said, sent, session, state } = world();
    session.hear({ t: 'view', source: 'desk', key: 'codex:a' });
    session.hear({ t: 'front', source: 'desk', on: true });
    expect(attached).not.toHaveBeenCalled();
    session.hear({ t: 'start', source: 'desk', on: true });
    session.hear({ t: 'start', source: 'desk', on: true });
    await vi.waitFor(() => expect(said).toEqual(['front true', 'view codex:a', 'on']));
    state.listener!({ t: 'touch', key: 'codex:a' });
    expect(sent).toEqual([{ t: 'source', source: 'desk', event: { t: 'touch', key: 'codex:a' } }]);
    session.hear({ t: 'view', source: 'desk' });
    session.hear({ t: 'view', source: 'another', key: 'x' });
    await vi.waitFor(() => expect(said.at(-1)).toBe('view undefined'));
    session.hear({ t: 'start', source: 'desk', on: false });
    expect(said.at(-1)).toBe('off');
    session.close();
    await vi.waitFor(() => expect(said.at(-1)).toBe('close'));
    expect(attached).toHaveBeenCalledTimes(1);
  });

  it('gets answers, and never anything about the way they came', async () => {
    const { session } = world();
    expect(await session.answer({ t: 'source', source: 'desk', name: 'setup', params: {} })).toEqual({ ok: true, r: { done: true } });
    expect(await session.answer({ t: 'source', source: 'desk', name: 'stop', params: { key: 'codex:a' } })).toEqual({ ok: false, code: 'refused', why: { say: 'error.finishFirst' } });
    expect(await session.answer({ t: 'source', source: 'desk', name: 'conv', params: { key: 'codex:a' } })).toEqual({ ok: false, code: 'failed' });
    expect(await session.answer({ t: 'bytes', source: 'desk', ref: 'film', part: 'small' })).toEqual({ ok: true, r: { data: film.subarray(0, 5).toString('base64'), mime: 'video/mp4', name: 'a.mp4', size: 5_000 } });
    expect(await session.answer({ t: 'bytes', source: 'desk', ref: 'gone' })).toEqual({ ok: false, code: 'refused', why: { say: 'file.gone' } });
    expect(await session.answer({ t: 'source', source: 'another', name: 'setup', params: {} })).toEqual({ ok: false, code: 'unsupported' });
  });

  it('is told that there is no engine, and finds one that comes later', async () => {
    vi.useFakeTimers();
    let isThere = false;
    const { client, said } = engine();
    const { sent, session } = world(async () => {
      if (!isThere) throw new Error(`Nothing at ${TOKEN}`);
      return client;
    });
    expect(await session.answer({ t: 'source', source: 'desk', name: 'setup', params: {} })).toEqual({ ok: false, code: 'refused', why: { say: 'error.offline' } });
    session.hear({ t: 'start', source: 'desk', on: true });
    await vi.advanceTimersByTimeAsync(1);
    expect(sent.map(({ event }) => event)).toEqual([{ t: 'down', why: 'away' }]);
    isThere = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(said).toContain('on');
    expect(JSON.stringify(sent)).not.toContain(TOKEN);
  });

  it('ends a client that comes after it was closed', async () => {
    const one = engine();
    let arrive = (_: Client) => {};
    const { session } = world(() => new Promise((resolve) => { arrive = resolve; }));
    session.hear({ t: 'start', source: 'desk', on: true });
    session.close();
    arrive(one.client);
    await vi.waitFor(() => expect(one.said).toContain('close'));
    expect(one.said).not.toContain('on');
  });
});

describe('media', () => {
  it('plays a film in parts, read only as far as they are taken', async () => {
    const { said, session } = world();
    const whole = await media(session, 'ref=film');
    expect([whole.status, whole.headers.get('content-type'), whole.headers.get('content-length')]).toEqual([200, 'video/mp4', '5000']);
    expect(said.length).toBeLessThan(3);
    expect(Buffer.from(await whole.arrayBuffer())).toEqual(film);
    const part = await media(session, 'ref=film', 'bytes=4000-');
    expect([part.status, part.headers.get('content-range')]).toEqual([206, 'bytes 4000-4999/5000']);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(film.subarray(4_000));
    expect((await media(session, 'ref=film', 'bytes=9000-')).status).toBe(416);
    expect(Buffer.from(await (await media(session, 'ref=film&small=1')).arrayBuffer())).toHaveLength(5);
  });

  it('is nothing without a file, and cut where the file ends early', async () => {
    const { session, state } = world();
    for (const query of ['', 'ref=', 'ref=gone']) expect((await media(session, query)).status, query).toBe(404);
    expect((await media(session, 'ref=film', undefined, 'POST')).status).toBe(404);
    const cut = await media(session, 'ref=film');
    state.isGone = true;
    await expect(cut.arrayBuffer()).rejects.toThrow();
  });

  it('never lets a file of an Agent be a page of the app', async () => {
    const { session } = world();
    const page = await media(session, 'ref=page');
    expect(page.headers.get('content-disposition')).toMatch(/^attachment/);
    expect(page.headers.get('content-security-policy')).toContain('sandbox');
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
  });
});
