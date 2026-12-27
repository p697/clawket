import { type Modes, Refused, type Route } from '@clawket/inbox';
import { describe, expect, it } from 'vitest';
import { reviewPermissions } from '../../src/store/permissions';
import { answers, computer, FULL, hostOf, item, KEY, open, useClock } from './bench';

useClock();

const route: Route = { how: 'no', why: { say: 'route.confirmSettings' } };
const ordinary = { id: 'workspace', name: 'Project' };
const full = { id: 'full-access', name: 'Full access', full: true as const };
const choices: Modes = { modes: [ordinary, full] };

async function setup() {
  const host = hostOf({ can: { permissions: true, conv: true } });
  host.agents[0]!.modes = true;
  const source = computer('desk', [item('codex:a'), item('codex:b')], { host, more: { 'codex:a': { route } } });
  const { store, host: shell } = await open(source);
  const writes: string[] = [];
  let closed = false;
  let offered: Modes = choices;
  store.draft(KEY, { text: 'let me send it myself' });
  answers(source, 'permissions', async ({ key, mode }) => {
    expect(key).toBe('codex:a');
    if (!mode) return offered;
    writes.push(mode);
    return { ...offered, now: mode };
  });
  const read = () => reviewPermissions(store, KEY, () => closed);
  return { source, store, shell, writes, read, change(next: Modes) { offered = next; }, close() { closed = true; } };
}

describe('reviewing a conversation permission', () => {
  it('uses the actual id, reads the route again and does not send an existing draft', async () => {
    const { source, store, writes, read } = await setup();
    const list = await read();
    expect(list.now).toBeUndefined();
    answers(source, 'conv', async ({ key }) => ({ ...source.read(key), route: { how: 'send' } }));
    await list.choose(ordinary);
    expect(writes).toEqual(['workspace']);
    expect(store.now().convs[KEY]?.route).toEqual({ how: 'send' });
    expect(store.now().drafts[KEY]?.text).toBe('let me send it myself');
    expect(source.asked.some((name) => name.startsWith('send'))).toBe(false);
    await expect(list.choose(ordinary)).rejects.toBeInstanceOf(Refused);
    expect(writes).toHaveLength(1);
  });

  it('never defaults to a mode and requires a separate confirmation for full access', async () => {
    const { change, read, writes } = await setup();
    change({ ...choices, now: 'custom' });
    const list = await read();
    expect(list.now).toBe('custom');
    await expect(list.choose(full)).rejects.toBeInstanceOf(Refused);
    await expect(list.choose({ ...ordinary })).rejects.toBeInstanceOf(Refused);
    expect(writes).toEqual([]);
    await list.choose(full, true);
    expect(writes).toEqual(['full-access']);
  });

  it('does not write an ambiguous list or an option whose meaning or current value changed', async () => {
    const { change, read, writes } = await setup();
    change({ modes: [ordinary, ordinary] });
    await expect(read()).rejects.toBeInstanceOf(Refused);
    change({ modes: [{ id: 'full-access', name: 'Project' }] });
    await expect(read()).rejects.toBeInstanceOf(Refused);
    change(choices);
    const review = await read();
    change({ ...choices, now: 'workspace' });
    await expect(review.choose(full, true)).rejects.toBeInstanceOf(Refused);
    expect(writes).toEqual([]);
  });

  it.each(['close', 'switch', 'reconnect', 'access', 'view-only'])('expires on %s', async (event) => {
    const { source, store, shell, close, read, writes } = await setup();
    const list = await read();
    if (event === 'close') close();
    if (event === 'switch') store.open('desk/codex:b');
    if (event === 'reconnect') { source.fall(); source.rise(); }
    if (event === 'access') shell.tell({ t: 'access', access: { ...FULL, loading: true } });
    if (event === 'view-only') source.tell({
      t: 'hello', host: hostOf(), items: [item('codex:a')], asOf: Date.now(), me: { id: 'here', owner: false, write: false },
    });
    await expect(list.choose(ordinary)).rejects.toBeInstanceOf(Refused);
    expect(writes).toEqual([]);
  });

  it('rechecks the open conversation after the final read and before any permission write', async () => {
    const { source, store, read } = await setup();
    const list = await read();
    const requests: string[] = [];
    answers(source, 'permissions', async ({ mode }) => {
      requests.push(mode ?? 'read');
      store.open('desk/codex:b');
      return choices;
    });
    await expect(list.choose(full, true)).rejects.toBeInstanceOf(Refused);
    expect(requests).toEqual(['read']);
  });

  it('never treats a rejected or mismatched receipt as a confirmed setting', async () => {
    const { source, store, read } = await setup();
    for (const reply of ['refused', 'other']) {
      answers(source, 'permissions', async ({ mode }) => {
        if (!mode) return choices;
        if (reply === 'refused') throw new Refused({ say: 'error.viewOnly' });
        return { ...choices, now: 'full-access' };
      });
      const list = await read();
      await expect(list.choose(ordinary)).rejects.toMatchObject({
        why: { say: reply === 'other' ? 'error.uncertain' : 'error.viewOnly' },
      });
      expect(store.now().convs[KEY]?.route).toEqual(route);
    }
  });
});
