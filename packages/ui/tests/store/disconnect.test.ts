import { describe, expect, it } from 'vitest';
import { unsent } from '../../src/devices/unsent';
import { desk, echo, FULL, KEY, NOON, open, page, shell, useClock } from './bench';

useClock();
const paired = {
  id: 'desk', name: 'Desk', room: 'sample', key: 'one', pub: 'two',
  relay: 'https://example.invalid', invited: 'https://example.invalid', near: [],
};
const other = 'other/codex:a';

describe('offering local text before the phone disconnects', () => {
  it('separates machines, uncertain messages, drafts and deliveries without following another destination', async () => {
    const drafts = { [KEY]: { text: 'still writing' }, new: { text: 'not addressed' }, [other]: { text: 'other draft' } };
    const outbox = [
      echo('unknown', { state: 'unsure' }), echo('copy', { key: other }), echo('confirmed', { state: 'sent', to: 'sent' }),
      echo('held', { state: 'sent', to: 'waiting' }), echo('failed', { state: 'failed' }),
    ];
    const { store, host } = await page([], shell({ links: [paired], last: { drafts, outbox } }));
    const saved = unsent(store.now(), 'desk');
    expect(saved.map(({ text }) => text)).toEqual(['still writing', 'Text unknown', 'Text held', 'Text failed']);
    host.tell({ t: 'links', links: [paired] });
    expect(store.now().drafts).toEqual(drafts);
    host.tell({ t: 'links', links: [] });
    expect(store.now().drafts).toEqual({ new: drafts.new, [other]: drafts[other]! });
    expect(Object.keys(store.now().echoes)).toEqual([other]);
    expect(saved[0]?.text).toBe('still writing');
    expect(host.of('share/sent')).toEqual([]);
  });

  it('does not include a queue from another device or an item that is now restricted', async () => {
    const source = desk({
      queued: [
        { at: NOON, state: 'waiting', text: 'my queue', nonce: 'q' },
        { at: NOON, state: 'waiting', text: 'not mine', by: 'another device', nonce: 'r' },
      ],
      unsure: [{ at: NOON, text: 'unclear', nonce: 's' }],
    });
    const { store, host } = await open(source, shell({ links: [paired] }));
    const state = store.now();
    expect(unsent(state, 'desk').map(({ text }) => text)).toEqual(['my queue', 'unclear']);
    expect(unsent({ ...state, access: { ...FULL, full: false, loading: true } }, 'desk')).toEqual([]);
    source.fall('needs-you');
    expect(store.now().openKey).toBe(KEY);
    host.tell({ t: 'links', links: [] });
    expect(store.now().openKey).toBeUndefined();
    expect(store.now().convs[KEY]).toBeUndefined();
  });
});
