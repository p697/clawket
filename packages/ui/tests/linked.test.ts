import { Refused, linkSource, type FromHost, type LinkRef, type UiHost } from '@clawket/inbox';
import { digest, toBase64Url, writeInvite, type ChannelEvent, type DeviceChannel, type Reply } from '@clawket/link';
import { afterEach, expect, it, vi } from 'vitest';
import { LinkSource, channelFor, resultOf } from '../src/source/link';
import { confirm, pair, save } from '../src/source/pair';
import { sourcesOf } from '../src/source/sources';

const key = new Uint8Array(32).fill(1);
const relay = 'https://example.invalid';
const link: LinkRef = {
  id: linkSource(digest(key)), pub: toBase64Url(key), key: toBase64Url(new Uint8Array(32).fill(2)),
  name: 'Home', room: toBase64Url(key.subarray(0, 16)), invited: relay, relay, near: [],
};

function fixture() {
  const watchers = new Set<(e: FromHost) => void>();
  const send = vi.fn();
  const host = {
    kind: 'phone', links: [link], sources: [{ kind: 'connection', id: 'old' }],
    version: '4', language: 'zh-Hans', device: 'Phone', send, ask: vi.fn(),
    on: (listen: (event: FromHost) => void) => { watchers.add(listen); return () => watchers.delete(listen); },
  } as unknown as UiHost;
  const listeners = new Set<(e: ChannelEvent) => void>();
  const channel = {
    connect: vi.fn(), close: vi.fn(), learn: vi.fn(), front: vi.fn(), wake: vi.fn(), view: vi.fn(),
    request: vi.fn(async (): Promise<Reply> => ({ ok: false, written: true, code: 'failed' })),
    on: (listen: (event: ChannelEvent) => void) => { listeners.add(listen); return () => listeners.delete(listen); },
  } satisfies DeviceChannel;
  return {
    host, send, channel,
    emit(event: ChannelEvent) { for (const f of listeners) f(event); },
    tell(event: FromHost) { for (const f of watchers) f(event); },
  };
}

afterEach(() => { vi.useRealTimers(); });

it('reuses both the legacy and linked sources when a page receives a newer list', () => {
  const { host } = fixture();
  const [old, current] = sourcesOf(host);
  expect([old?.kind, current?.kind]).toEqual(['connection', 'link']);
  const again = sourcesOf({ ...host, links: [{ ...link, name: 'Other' }, link] }, [old!, current!]);
  expect(again).toHaveLength(2);
  expect(again[0]).toBe(old);
  expect(again[1]).toBe(current);
  expect(sourcesOf({ ...host, links: [] }, again)).toEqual([old]);
});

it('keeps the original invitation, ignores owner-only events and wakes only a running channel', () => {
  const { host, channel, emit, tell, send } = fixture();
  const source = new LinkSource(host, link, channel);
  const heard = vi.fn();
  source.on(heard);
  source.start();
  source.start();
  expect(channel.connect).toHaveBeenCalledTimes(1);
  tell({ t: 'net', online: true });
  tell({ t: 'active', on: true });
  emit({ t: 'event', event: { t: 'pair' } });
  emit({ t: 'event', event: { t: 'up' } });
  expect(heard).not.toHaveBeenCalled();
  emit({ t: 'up', way: 'near' });
  channel.learn.mockReturnValue({ relay: 'https://next.invalid', near: [] });
  emit({ t: 'event', event: { t: 'host', host: { name: 'Studio', agents: [] } } });
  expect(send).toHaveBeenCalledWith({ t: 'link/save', link: { ...link, name: 'Studio', relay: 'https://next.invalid' } });
  emit({ t: 'down', why: 'stranger' });
  expect(heard).toHaveBeenLastCalledWith({ t: 'down', why: 'needs-you' });
  source.stop();
  tell({ t: 'active', on: true });
  expect(channel.wake).toHaveBeenCalledTimes(2);
  expect(channel.close).toHaveBeenCalledOnce();
});

it('does not repeat a possibly written send or downgrade an uncertain refusal to offline', () => {
  const failed = { ok: false, written: true, code: 'failed' } as const;
  expect(resultOf('send', failed)).toEqual({ to: 'unsure' });
  expect(resultOf('create', failed)).toEqual({ to: 'unsure' });
  expect(() => resultOf('send', { ...failed, written: false })).toThrow(Refused);
  expect(() => resultOf('send', { ...failed, code: 'forbidden' })).toThrow(Refused);
  expect(() => resultOf('send', { ...failed, code: 'refused', error: { say: 'error.offline' } })).toThrow(Refused);
});

it('requests only the byte range asked for and preserves a file refusal', async () => {
  const { host, channel } = fixture();
  const source = new LinkSource(host, link, channel);
  const data = Uint8Array.of(1, 2);
  channel.request.mockResolvedValueOnce({ ok: true, data, size: 4 });
  expect(await source.bytes('part', { at: 2, n: 2 })).toMatchObject({ data, size: 4 });
  expect(channel.request).toHaveBeenCalledWith('bytes', { ref: 'part', at: 2, n: 2 });
  channel.request.mockResolvedValueOnce({ ok: false, written: true, code: 'refused', error: { say: 'file.changed' } });
  await expect(source.bytes('part', 'small')).rejects.toMatchObject({ why: { say: 'file.changed' } });
});

it('waits for hello and for the shell to save the matching computer, never just a socket', async () => {
  const { send, host, channel, emit, tell } = fixture();
  const result = confirm(channel, link);
  emit({ t: 'up', way: 'far' });
  expect(channel.close).not.toHaveBeenCalled();
  emit({ t: 'event', event: { t: 'hello', host: { name: 'Studio', agents: [] } } });
  const joined = await result;
  expect(joined.name).toBe('Studio');
  expect(channel.close).toHaveBeenCalledOnce();
  const saved = save(host, joined);
  expect(send).toHaveBeenCalledWith({ t: 'link/save', link: joined });
  tell({ t: 'links', links: [{ ...joined, pub: link.key }] });
  tell({ t: 'links', links: [joined] });
  expect(await saved).toBe(joined);
});

it('never sends an invitation to a different relay or asks the vault about malformed codes', async () => {
  const { host } = fixture();
  expect(() => channelFor(host, { ...link, relay: 'https://different.invalid' })).toThrow(Refused);
  expect(() => channelFor(host, { ...link, id: 'here' })).toThrow(Refused);
  await expect(pair(host, 'unrelated')).rejects.toThrow(Refused);
  const encoded = writeInvite({ ...link, code: link.room, relay: 'production' });
  await expect(pair({ ...host, linkService: { environment: 'preview', origin: relay } }, encoded)).rejects.toThrow(Refused);
  expect(host.ask).not.toHaveBeenCalled();
});

it('cancels an unfinished claim and closes a computer that will not answer', async () => {
  vi.useFakeTimers();
  const { channel, emit } = fixture();
  const pending = confirm(channel, link);
  emit({ t: 'down', why: 'stranger' });
  await expect(pending).rejects.toMatchObject({ why: { say: 'error.inviteExpired' } });
  const timeout = confirm(channel, link);
  vi.advanceTimersByTime(30_000);
  await expect(timeout).rejects.toThrow(Refused);
  const stop = new AbortController();
  const aborted = confirm(channel, link, stop.signal);
  stop.abort();
  await expect(aborted).rejects.toThrow(Refused);
  expect(channel.close).toHaveBeenCalledTimes(3);
});
