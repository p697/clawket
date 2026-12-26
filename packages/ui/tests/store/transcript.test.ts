import { type Conv, formatConversationExport, Refused, type UiHost } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { save } from '../../src/files/save';
import { exportOf } from '../../src/store/transcript';
import { answers, computer, desk, item, KEY, open, pass, turn, useClock } from './bench';

useClock();
const read = async (kind: 'connection' | 'link' = 'link') => {
  const source = kind === 'link' ? desk() : computer('desk', [item('codex:a')], { kind });
  const { store, host } = await open(source);
  const row = store.now().opened!;
  const controller = new AbortController();
  const capture = () => exportOf(store, row, controller.signal);
  const set = (read: (cursor?: string) => Partial<Conv>) => answers(source, 'conv', async ({ cursor }) =>
    ({ ...source.read('codex:a'), ...read(cursor) }));
  return { store, host, source, capture, set, controller };
};

describe('portable transcript', () => {
  it('keeps page order, drops duplicate ids and includes no internal metadata or file handles', async () => {
    const { capture, set, store } = await read();
    const saved = store.now().convs[KEY];
    const recent = turn('b', { me: { text: 'new', files: [{ image: false, name: '/private/file.txt', ref: 'secret' }] } });
    set(cursor => cursor ? { turns: [turn('a'), recent] } : { turns: [recent], cursor: 'older' });
    const { result } = await capture();
    expect(result.messages.map(({ text }) => text)).toEqual(['Question a', 'Reply a', 'new', 'Reply b']);
    expect(result.messages[2].attachments).toEqual(['file.txt']);
    expect(formatConversationExport(result, 'json', { user: 'Person', assistant: 'Assistant' })).not.toMatch(/private|secret|nonce/);
    expect(store.now().convs[KEY]).toBe(saved);
  });

  it('accepts a 3.x source that now returns exactly the collected history', async () => {
    const { set, capture } = await read('connection');
    let expanded = false;
    set(cursor => {
      if (cursor) { expanded = true; return { turns: [turn('older')] }; }
      return expanded ? { turns: [turn('older'), turn('last')] } : { turns: [turn('last')], cursor: 'before' };
    });
    expect((await capture()).result.messages).toHaveLength(4);
  });

  it('rejects stale pages and incomplete or oversized histories', async () => {
    const { set, capture } = await read();
    set(() => ({ cursor: 'same' }));
    await expect(capture()).rejects.toThrow('export_changed');
    set(() => ({ turns: [turn('one', { note: { say: 'error.incomplete' } })] }));
    await expect(capture()).rejects.toBeInstanceOf(Refused);
    set(() => ({ turns: [turn('one', { me: { text: 'x'.repeat(2_000_001) } })] }));
    await expect(capture()).rejects.toThrow('export_too_large');
    set(() => ({ turns: [turn('one', { me: { text: 'not yet', wait: 'official' } })] }));
    await expect(capture()).rejects.toThrow('export_running');
    let index = 0;
    set(() => ({ turns: [turn(String(index++))] }));
    await expect(capture()).rejects.toThrow('export_changed');
    set(cursor => ({ turns: [turn('same', { me: { text: cursor ?? 'latest' } })], ...(!cursor && { cursor: 'older' }) }));
    await expect(capture()).rejects.toThrow('export_changed');
  });

  it('never finishes transferring a large file after losing access to its source', async () => {
    const { source, capture } = await read();
    const { check } = await capture();
    const sent: boolean[] = [];
    const host = {
      kind: 'phone', ask: async ({ more }: { more: boolean }) => { sent.push(more); source.fall(); return true; },
    } as unknown as UiHost;
    const blob = new Blob(['字'.repeat(120_000)], { type: 'text/markdown' });
    await expect(save(host, 'chat.md', { url: '', blob }, 'save', check)).rejects.toThrow();
    expect(sent).toEqual([true]);
  });

  it('stops on a new reply, navigation, disconnect or cancellation including after the last read', async () => {
    const { set, capture, source, store, controller } = await read();
    const { check } = await capture();
    set(() => ({ live: { runId: 'r', text: '', startedAt: Date.now(), steps: 0, said: [] } }));
    await expect(capture()).rejects.toThrow('export_running');
    source.fall();
    expect(check).toThrow();
    source.rise();
    await pass();
    expect(check).toThrow();
    store.close();
    expect(check).toThrow();
    controller.abort();
    await expect(capture()).rejects.toThrow('export_cancelled');
  });
});
