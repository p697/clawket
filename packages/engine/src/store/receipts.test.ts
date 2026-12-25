import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Refused, type Sent } from '@clawket/inbox';
import { describe, expect, it, vi } from 'vitest';
import { temporaryHome } from '../../test/home';
import { MOST_RECEIPTS, Receipts, type Call, type Id } from './receipts';

const HOUR = 60 * 60 * 1000;
const NOW = 1_800_000_000_000;
const id = (n = 1, device = 'phone'): Id => ({ device, nonce: `nonce-${String(n).padStart(10, '0')}` });
const read = (home: string) => JSON.parse(readFileSync(join(home, 'receipts.json'), 'utf8'));
const why = (work: Promise<unknown>) => work.then((value) => ({ value }), (error) => (error instanceof Refused ? error.why.say : `${error}`));
const refused = (say: string) => new Refused({ say });

/** A `send` whose Agent answers with `to`, counted. */
function send(to: Sent['to'] | Error = 'sent'): Call<Sent> & { calls: () => number } {
  let calls = 0;
  return {
    key: 'codex:a',
    work: async (mark) => {
      mark();
      calls += 1;
      if (to instanceof Error) throw to;
      return { to };
    },
    answer: (outcome) => ({ to: outcome }),
    calls: () => calls,
  };
}
/** Receipts old enough that a missing one proves the command was never received. */
function settledIn(): { home: string; now: { at: number }; open: () => Receipts } {
  const home = temporaryHome();
  const now = { at: NOW };
  new Receipts(home, () => now.at);
  now.at += HOUR;
  return { home, now, open: () => new Receipts(home, () => now.at) };
}

describe('receipts', () => {
  it('are on the disk before the Agent is called and when it has answered', async () => {
    const { home, now, open } = settledIn();
    const receipts = open();
    let during: unknown;
    const call = send();
    const result = await receipts.once(id(), { ...call, work: async (mark) => {
      mark();
      during = read(home).devices.phone[id().nonce];
      now.at += 5;
      return { to: 'sent' };
    } });
    expect(result).toEqual({ to: 'sent' });
    expect(during).toEqual({ state: 'started', at: NOW + HOUR, key: 'codex:a' });
    expect(read(home).devices.phone[id().nonce]).toEqual({ state: 'done', at: NOW + HOUR + 5, key: 'codex:a', result: { to: 'sent' } });
    expect(receipts.fate(id())).toEqual({ state: 'done', key: 'codex:a', to: 'sent' });
    expect(receipts.fate(id(2))).toEqual({ state: 'unknown' });
  });

  it('give a repeat the running call, then its result, also after a restart, and keep devices apart', async () => {
    const { open } = settledIn();
    const receipts = open();
    const call = send();
    const both = await Promise.all([receipts.once(id(), call), receipts.once(id(), call)]);
    expect([both, call.calls()]).toEqual([[{ to: 'sent' }, { to: 'sent' }], 1]);
    expect(await receipts.once(id(), call)).toEqual({ to: 'sent' });
    expect(await open().once(id(), call)).toEqual({ to: 'sent' });
    expect(call.calls()).toBe(1);
    await receipts.once(id(1, 'desktop'), call);
    expect(call.calls()).toBe(2);
  });

  it('leave nothing behind when the Agent provably got nothing, so the same nonce may run again', async () => {
    const { home, open } = settledIn();
    const receipts = open();
    expect(await why(receipts.once(id(), { ...send(), work: async () => { throw refused('error.uploadGone'); } }))).toBe('error.uploadGone');
    expect(await why(receipts.once(id(), send(refused('error.appBusy'))))).toBe('error.appBusy');
    expect([receipts.fate(id()), read(home).devices]).toEqual([{ state: 'unknown' }, {}]);
    expect(await receipts.once(id(), send())).toEqual({ to: 'sent' });
  });

  it('call everything else unsure, never a refusal, and never run it again', async () => {
    const { open } = settledIn();
    const receipts = open();
    for (const [n, error] of [new Error('socket hang up'), refused('error.uncertain')].entries()) {
      const call = send(error);
      expect(await receipts.once(id(n), call)).toEqual({ to: 'unsure' });
      expect(await open().once(id(n), call)).toEqual({ to: 'unsure' });
      expect(call.calls()).toBe(1);
      // An `answer` has no such result. It is refused, and stays refused.
      const other = { key: 'codex:a', work: call.work };
      expect(await why(receipts.once(id(n, 'desktop'), other))).toBe('error.uncertain');
      expect(await why(open().once(id(n, 'desktop'), other))).toBe('error.uncertain');
      expect(call.calls()).toBe(2);
    }
  });

  it('ask the Agent\'s own records about a command that a restart cut off', async () => {
    const { open } = settledIn();
    void open().once(id(), { ...send(), work: (mark) => { mark('codex:new'); return new Promise(() => {}); } });
    const after = open();
    expect(after.open()).toEqual([{ id: id(), key: 'codex:new' }]);
    expect(after.fate(id())).toEqual({ state: 'started', key: 'codex:new' });
    const call = send();
    const proof = vi.fn(async (): Promise<Sent | undefined> => ({ to: 'steered' }));
    expect(await after.once(id(), { ...call, proof })).toEqual({ to: 'steered' });
    expect([proof.mock.calls, call.calls(), after.open()]).toEqual([[['codex:new']], 0, []]);
  });

  it('say unsure after a restart when the Agent has no record or cannot be asked', async () => {
    const { open } = settledIn();
    const first = open();
    for (const n of [1, 2, 3]) void first.once(id(n), { ...send(), work: (mark) => { mark(); return new Promise(() => {}); } });
    const after = open();
    const call = send();
    expect(await after.once(id(1), { ...call, proof: async () => undefined })).toEqual({ to: 'unsure' });
    expect(await after.once(id(2), { ...call, proof: async () => { throw new Error('offline'); } })).toEqual({ to: 'unsure' });
    expect(await after.once(id(3), call)).toEqual({ to: 'unsure' });
    expect(call.calls()).toBe(0);
  });

  it('add the key of a new conversation, and survive a disk that refuses it by then', async () => {
    const { home, open } = settledIn();
    const receipts = open();
    const result = await receipts.once<{ key: string } & Sent>(id(), {
      work: async (mark) => {
        mark();
        expect(receipts.fate(id())).toEqual({ state: 'started' });
        rmSync(home, { recursive: true });
        mark('codex:new');
        expect(receipts.fate(id())).toEqual({ state: 'started', key: 'codex:new' });
        mkdirSync(home);
        return { key: 'codex:new', to: 'sent' };
      },
      answer: (to, key) => ({ to, key: key ?? '' }),
    });
    expect(result).toEqual({ key: 'codex:new', to: 'sent' });
    expect(open().fate(id())).toEqual({ state: 'done', key: 'codex:new', to: 'sent' });
  });

  it('refuse a command they cannot write down before the Agent hears of it', async () => {
    const { home, open } = settledIn();
    const receipts = open();
    rmSync(home, { recursive: true });
    const call = send();
    expect(await why(receipts.once(id(), call))).toBe('error.other');
    expect([call.calls(), receipts.fate(id()), receipts.troubles]).toEqual([0, { state: 'unknown' }, [{ file: 'receipts.json', what: 'unsaved' }]]);
    mkdirSync(home);
    expect(await receipts.once(id(), call)).toEqual({ to: 'sent' });
  });

  it('let nothing reach an Agent once the folder belongs to the next engine', async () => {
    const { home, open } = settledIn();
    const receipts = open();
    let finish = () => {};
    const late = receipts.once(id(1), { ...send(), work: async (mark) => {
      mark();
      await new Promise<void>((resolve) => { finish = resolve; });
      return { to: 'sent' };
    } });
    receipts.end();
    const next = open();
    await next.once(id(2), send());
    const call = send();
    expect([await why(receipts.once(id(3), call)), call.calls()]).toEqual(['error.other', 0]);
    finish();
    expect(await late).toEqual({ to: 'sent' });
    // The late answer did not undo what the next engine has written.
    expect(open().fate(id(2))).toEqual({ state: 'done', key: 'codex:a', to: 'sent' });
    expect(Object.keys(read(home).devices.phone)).toEqual([id(1).nonce, id(2).nonce]);
  });

  it('close a command for good, also one that was never received or is about to start', async () => {
    const { open } = settledIn();
    const receipts = open();
    const call = send();
    receipts.close(id(1), 'codex:a');
    expect(await why(open().once(id(1), call))).toBe('error.handled');
    expect(receipts.fate(id(1))).toEqual({ state: 'closed', key: 'codex:a' });
    const checking = receipts.once(id(2), { ...call, work: async (mark) => { await Promise.resolve(); return call.work(mark); } });
    receipts.close(id(2));
    expect(await why(checking)).toBe('error.handled');
    expect(call.calls()).toBe(0);
    // Too late for the Agent, but the answer does not open it again.
    const running = receipts.once(id(3), { ...call, work: async (mark) => { const sent = await call.work(mark); receipts.close(id(3)); return sent; } });
    expect(await running).toEqual({ to: 'sent' });
    expect(receipts.fate(id(3)).state).toBe('closed');
  });

  it('forget what is settled after a day, but nothing that is still open', async () => {
    const { now, open } = settledIn();
    const receipts = open();
    await receipts.once(id(1), send());
    receipts.close(id(2));
    receipts.queued(id(3), 'codex:a');
    void receipts.once(id(4), { ...send(), work: (mark) => { mark(); return new Promise(() => {}); } });
    now.at += 23 * HOUR;
    receipts.close(id(5));
    expect([1, 2, 3, 4].map((n) => open().fate(id(n)).state)).toEqual(['done', 'closed', 'queued', 'started']);
    now.at += 2 * HOUR;
    receipts.close(id(5));
    expect([1, 2, 3, 4].map((n) => open().fate(id(n)).state)).toEqual(['unknown', 'unknown', 'queued', 'started']);
  });

  it(`keep ${MOST_RECEIPTS} per device, drop the oldest settled one first and refuse when none is settled`, async () => {
    const { home, now } = settledIn();
    const known = (state: string) => Object.fromEntries(Array.from({ length: MOST_RECEIPTS }, (_, n) => [id(n).nonce, { state, at: now.at - n }]));
    const start = (state: string) => {
      writeFileSync(join(home, 'receipts.json'), JSON.stringify({ v: 1, min: 1, since: NOW, devices: { phone: known(state) } }));
      return new Receipts(home, () => now.at);
    };
    const full = start('done');
    expect(await full.once(id(9999), send())).toEqual({ to: 'sent' });
    expect(Object.keys(read(home).devices.phone)).toHaveLength(MOST_RECEIPTS);
    expect([full.fate(id(MOST_RECEIPTS - 1)).state, full.fate(id(0)).state]).toEqual(['unknown', 'done']);
    const call = send();
    expect(await why(start('queued').once(id(9999), call))).toBe('error.queueFull');
    expect(await start('queued').once(id(9999, 'desktop'), call)).toEqual({ to: 'sent' });
  });

  it('ask for proof before a first run only while an older receipt may be missing', async () => {
    const home = temporaryHome();
    const now = { at: NOW };
    const proof = vi.fn(async (): Promise<Sent | undefined> => undefined);
    const run = async (receipts: Receipts, n: number) => {
      const call = send();
      const result = await receipts.once(id(n), { ...call, proof });
      return [result.to, call.calls()];
    };
    const receipts = new Receipts(home, () => now.at);
    expect(await run(receipts, 1)).toEqual(['sent', 1]);
    now.at += HOUR;
    expect(await run(receipts, 2)).toEqual(['sent', 1]);
    expect(proof).toHaveBeenCalledTimes(1);
    // The file is lost. The page repeats a command the Agent already has.
    for (const name of ['receipts.json', 'receipts.json.bak']) writeFileSync(join(home, name), 'lost');
    const after = new Receipts(home, () => now.at);
    proof.mockResolvedValueOnce({ to: 'sent' });
    expect(await run(after, 2)).toEqual(['sent', 0]);
    proof.mockRejectedValueOnce(new Error('offline'));
    expect(await run(after, 3)).toEqual(['sent', 1]);
  });

  it('read a state of a newer engine as a command that may have run', async () => {
    const { home, open } = settledIn();
    const odd = { [id(1).nonce]: { state: 'paused', at: NOW }, [id(2).nonce]: 7 };
    writeFileSync(join(home, 'receipts.json'), JSON.stringify({ v: 2, min: 1, since: NOW, devices: { phone: odd } }));
    const receipts = open();
    const call = send();
    expect([await receipts.once(id(1), call), await receipts.once(id(2), call), call.calls()]).toEqual([{ to: 'unsure' }, { to: 'unsure' }, 0]);
  });

  it('refuse every command while their file needs a newer engine', async () => {
    const { home, open } = settledIn();
    const newer = JSON.stringify({ v: 2, min: 2, devices: {} });
    writeFileSync(join(home, 'receipts.json'), newer);
    const receipts = open();
    const call = send();
    expect(await why(receipts.once(id(), call))).toBe('error.other');
    expect([call.calls(), readFileSync(join(home, 'receipts.json'), 'utf8')]).toEqual([0, newer]);
  });
});
