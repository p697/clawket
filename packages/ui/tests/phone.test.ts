import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseUp, type Up } from '@clawket/inbox';
import { phoneHost, type PhoneWindow } from '../src/host/phone';
import { shellSources } from '../src/source/shell';

const state = {
  t: 'boot', kind: 'phone', look: {}, insets: {}, access: {}, can: {}, prefs: {}, language: 'zh-Hans',
  links: [], sources: [{ id: 'one', kind: 'connection' }],
};

function open() {
  const sent: Up[] = [];
  const page: PhoneWindow = { ReactNativeWebView: { postMessage(json) {
    const up = parseUp(json, 'new');
    if (!up || 'unsupported' in up) throw new Error('bad envelope');
    sent.push(up);
  } } };
  const ready = phoneHost(page, 'test');
  const tell = (m: object) => page.__clawket!(JSON.stringify({ v: 1, run: 'new', ...m }));
  return { page, sent, tell, ready };
}

describe('the installed page', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('cancels both retries when the shell answers immediately', async () => {
    const { tell, sent, ready } = open();
    tell(state);
    await ready;
    vi.advanceTimersByTime(1000);
    expect(sent.map((m) => m.t)).toEqual(['hello']);
  });

  it('does not open with an empty, stale or mixed outbox after an interrupted boot', async () => {
    const { tell, ready, sent } = open();
    const boot = { ...state, last: { outbox: [] }, outboxId: '2' };
    const outbox = [{ nonce: 'once', text: '字'.repeat(140_000), pics: [], at: 1, state: 'unsure' }];
    tell(boot);
    tell({ t: 'boot/outbox', run: 'stale', id: '2', outbox });
    tell(boot);
    tell({ t: 'boot/outbox', id: '1', outbox });
    tell(boot);
    vi.advanceTimersByTime(300);
    expect(sent).toHaveLength(3);
    tell({ t: 'boot/outbox', id: '2', outbox });
    tell(boot);
    const host = await ready;
    tell({ t: 'boot/outbox', id: '2', outbox: [] });
    expect(host.last?.outbox).toEqual(outbox);
  });

  it('waits for a complete boot, updates fields before telling anyone and ignores late events', async () => {
    const { tell, page, ready, sent } = open();
    page.__clawket!('bad');
    tell({ t: 'boot' });
    tell({ ...state, v: 2 });
    vi.advanceTimersByTime(64);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(2);
    vi.advanceTimersByTime(536);
    expect(sent.map((m) => m.t)).toEqual(['hello', 'hello', 'hello', 'hello']);
    tell(state);
    const host = await ready;
    vi.advanceTimersByTime(1000);
    expect(sent).toHaveLength(4);
    const langs: string[] = [];
    const off = host.on(() => langs.push(host.language));
    tell({ t: 'language', run: 'old', language: 'de' });
    tell({ ...state, run: 'old' });
    tell({ t: 'language', language: 'ar', rtl: true });
    off();
    tell({ t: 'language', language: 'en', rtl: false });
    expect(langs).toEqual(['ar']);
    expect(host.rtl).toBe(false);
  });

  it('carries only an explicit opening, and keeps each subscription on its own computer', async () => {
    const { tell, ready, sent } = open();
    tell(state);
    const host = await ready;
    const initial = shellSources(host);
    const source = initial[0];
    const listen = vi.fn();
    const off = source.on(listen);
    source.start();
    source.view('room', true);
    source.view('room');
    tell({ t: 'sources', sources: [{ id: 'two', kind: 'connection' }, ...state.sources] });
    expect(shellSources(host, initial)[1]).toBe(source);
    for (const id of ['one', 'two']) tell({ t: 'source', source: id, event: { t: 'up', way: 'here' } });
    off();
    source.stop();
    expect(listen).toHaveBeenCalledTimes(1);
    expect(sent.slice(1).map((m) => m.t)).toEqual(['start', 'view', 'view', 'start']);
    expect(sent[2]).toMatchObject({ source: 'one', key: 'room', opened: true });
    expect(sent[3]).not.toHaveProperty('opened');
  });

  it('marks an unanswered send unsure, never sends again and distinguishes an actual refusal', async () => {
    const { tell, ready, sent } = open();
    tell(state);
    const [source] = shellSources(await ready);
    const message = { key: 'key', text: '你好', nonce: 'a' };
    const send = source.ask('send', message);
    tell({ t: 'answer', run: 'old', ask: '1', ok: true, r: { to: 'sent' } });
    vi.advanceTimersByTime(60_000);
    expect(await send).toEqual({ to: 'unsure' });
    expect(sent.filter((m) => m.t === 'source')).toHaveLength(1);
    expect(sent.at(-1)).toMatchObject({ t: 'drop', ask: '1' });
    const next = source.ask('send', { ...message, nonce: 'b' });
    tell({ t: 'answer', ask: '2', ok: false, code: 'refused', why: { say: 'error.locked' } });
    await expect(next).rejects.toMatchObject({ why: { say: 'error.locked' } });
    await expect(source.ask('send', { ...message, text: '图'.repeat(200_000) })).rejects.toMatchObject({ why: { say: 'error.tooLarge' } });
  });

  it('drops a cancelled request and leaves human choices alone', async () => {
    const { tell, ready, sent } = open();
    tell(state);
    const host = await ready;
    const controller = new AbortController();
    const result = host.ask({ t: 'pick', from: 'library', max: 4 }, controller.signal);
    vi.advanceTimersByTime(120_000);
    expect(sent).toHaveLength(2);
    controller.abort();
    await expect(result).rejects.toMatchObject({ code: 'cancelled' });
    expect(sent.at(-1)).toMatchObject({ t: 'drop', ask: '1' });
    await expect(host.ask({ t: 'paste' }, controller.signal)).rejects.toMatchObject({ code: 'cancelled' });
    expect(sent).toHaveLength(3);
  });

  it('does not combine two answers, or deliver one with pieces missing', async () => {
    const { page, tell, ready } = open();
    tell(state);
    const host = await ready;
    const heard = vi.fn();
    host.on(heard);
    const value = '😀\\\u2028\u2029$' + '{' + String.fromCharCode(96) + '长'.repeat(190_000);
    const json = JSON.stringify({ v: 1, run: 'new', t: 'pref', name: 'round', value });
    const parts = json.match(/[\s\S]{1,80000}/g)!;
    const part = (id: string, i: number) => page.__clawketPart!(id, i, parts.length, parts[i]);
    page.__clawket!(json);
    part('a', 0); part('a', 2); part('a', 1);
    part('b', 0); part('c', 1); part('b', 2);
    expect(heard).not.toHaveBeenCalled();
    parts.forEach((_, i) => part('d', i));
    expect(heard).toHaveBeenCalledTimes(1);
    expect(host.prefs.round).toEqual(value);
  });
});
