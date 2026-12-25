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
      await Promise.resolve();
      // Nothing is known of it yet, but it is no message that never came.
      expect(receipts.fate(id())).toEqual({ state: 'started' });
      mark();
      during = read(home).devices.phone[id().nonce];
      now.at += 5;
      return { to: 'sent' };
    } });
    expect(result).toEqual({ to: 'sent' });
    expect(during).toEqual({ state: 'started', at: NOW + HOUR, key: 'codex:a' });
    expect(read(home).devices.phone[id().nonce]).toEqual({ state: 'done', at: NOW + HOUR + 5, since: NOW + HOUR, key: 'codex:a', result: { to: 'sent' } });
    expect(receipts.fate(id())).toEqual({ state: 'done', key: 'codex:a', to: 'sent' });
    expect(receipts.fate(id(2))).toEqual({ state: 'unknown' });
    now.at += 1_000;
    await receipts.once(id(3), send());
    receipts.close(id(4));
    expect(open().recent()).toEqual([id(), id(3)]);
    now.at += 10 * 60 * 1000 - 500;
    expect(open().recent()).toEqual([id(3)]);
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

  it('keep the key when the message for the new conversation is marked', async () => {
    const { open } = settledIn();
    const receipts = open();
    const call: Call<{ key?: string } & Sent> = {
      work: async (mark) => {
        mark();
        mark('codex:new');
        mark();
        throw new Error('The connection broke off');
      },
      answer: (to, key) => ({ to, ...(key ? { key } : {}) }),
    };
    expect(await receipts.once(id(), call)).toEqual({ key: 'codex:new', to: 'unsure' });
    expect(receipts.fate(id())).toEqual({ state: 'done', key: 'codex:new', to: 'unsure' });
  });

  it('tell every error before the mark as a refusal, and leave nothing behind', async () => {
    const receipts = settledIn().open();
    const cause = new Error('EIO');
    const refusal = await receipts.once(id(), { ...send(), work: () => Promise.reject(cause) }).catch((error) => error);
    expect(refusal).toMatchObject({ why: { say: 'error.other' }, cause });
    expect(receipts.fate(id())).toEqual({ state: 'unknown' });
    expect(await receipts.once(id(), send())).toEqual({ to: 'sent' });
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

  it.each([
    ['are damaged', ['receipts.json', 'receipts.json.bak']],
    ['come from their copy', ['receipts.json']],
  ])('run a command without one only when the Agent has no record of it, after they %s', async (_, lost) => {
    const home = temporaryHome();
    const now = { at: NOW };
    const open = () => new Receipts(home, () => now.at);
    const run = async (receipts: Receipts, n: number, proof?: Call<Sent>['proof']) => {
      const call = send();
      const result = await receipts.once(id(n), { ...call, proof });
      return [result.to, call.calls(), receipts.fate(id(n)).to];
    };
    const never = vi.fn(async () => undefined);
    const none = async () => undefined;
    const proven = async (): Promise<Sent> => ({ to: 'steered' });
    const offline = () => Promise.reject(new Error('offline'));
    // A new folder has lost nothing.
    expect(await run(open(), 1, never)).toEqual(['sent', 1, 'sent']);
    for (const name of lost) writeFileSync(join(home, name), 'lost');
    const after = open();
    expect([await run(after, 2, none), await run(after, 3, proven), await run(after, 4, offline), await run(after, 5)]).toEqual([
      ['sent', 1, 'sent'], ['steered', 0, 'steered'], ['unsure', 0, 'unsure'], ['unsure', 0, 'unsure'],
    ]);
    const answer: Call<Sent> = { work: send().work };
    expect(await why(after.once(id(6), answer))).toBe('error.uncertain');
    // The next start still knows of the loss, and all of the answers.
    expect(await run(open(), 7, offline)).toEqual(['unsure', 0, 'unsure']);
    now.at += HOUR;
    const later = open();
    expect([await run(later, 3, never), await run(later, 4, never), await run(later, 5), await run(later, 8, never)]).toEqual([
      ['steered', 0, 'steered'], ['unsure', 0, 'unsure'], ['unsure', 0, 'unsure'], ['sent', 1, 'sent'],
    ]);
    expect(never).not.toHaveBeenCalled();
  });

  it('stay closed when the user is done with a command while the Agent is asked about it', async () => {
    const { home, open } = settledIn();
    writeFileSync(join(home, 'receipts.json'), 'lost');
    const receipts = open();
    const call = send();
    const asked = (told: Sent | undefined) => async () => { receipts.close(id()); return told; };
    expect(await why(receipts.once(id(), { ...call, proof: asked(undefined) }))).toBe('error.handled');
    expect([call.calls(), receipts.fate(id()).state]).toEqual([0, 'closed']);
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
