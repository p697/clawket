import type { SourceEvent } from '@clawket/inbox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Invitation, Requests } from './pairing';

const RIGHTS = { write: false, scope: [{ agent: 'codex' }] };
const MINUTE = 60_000;

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date', 'performance'], now: 1_800_000_000_000 }); });
afterEach(() => { vi.useRealTimers(); });

describe('an invitation', () => {
  it('gives its rights to the first device that shows the code, and only to that', () => {
    const invitation = new Invitation();
    const { code, until } = invitation.offer(RIGHTS);
    expect(Buffer.from(code, 'base64url')).toHaveLength(16);
    expect(until).toBe(Date.now() + 5 * MINUTE);
    expect(invitation.claim(code, (rights) => rights)).toEqual(RIGHTS);
    expect(invitation.claim(code, (rights) => rights)).toBeUndefined();
  });

  it('takes no wrong code, and the right one still counts afterwards', () => {
    const invitation = new Invitation();
    const { code } = invitation.offer(RIGHTS);
    const admit = vi.fn(() => 'in');
    for (const wrong of ['', 'x', code.slice(1), `${code} `, code.toLowerCase(), new Invitation().offer(RIGHTS).code]) {
      if (wrong !== code) expect(invitation.claim(wrong, admit)).toBeUndefined();
    }
    expect(admit).not.toHaveBeenCalled();
    expect(invitation.claim(code, admit)).toBe('in');
  });

  it('ends after five minutes, by whichever clock says so first', () => {
    const invitation = new Invitation();
    const last = invitation.offer(RIGHTS);
    vi.advanceTimersByTime(5 * MINUTE - 1);
    expect(invitation.claim(last.code, () => 'in')).toBe('in');
    const late = invitation.offer(RIGHTS);
    vi.advanceTimersByTime(5 * MINUTE);
    expect(invitation.claim(late.code, () => 'in')).toBeUndefined();
    const slept = invitation.offer(RIGHTS);
    vi.setSystemTime(Date.now() + 6 * MINUTE);
    expect(invitation.claim(slept.code, () => 'in')).toBeUndefined();
    const setBack = invitation.offer(RIGHTS);
    vi.advanceTimersByTime(6 * MINUTE);
    vi.setSystemTime(Date.now() - 60 * MINUTE);
    expect(invitation.claim(setBack.code, () => 'in')).toBeUndefined();
  });

  it('is cancelled by the next one', () => {
    const invitation = new Invitation();
    const [old, next] = [invitation.offer(RIGHTS), invitation.offer({ write: true, scope: 'all' })];
    expect(invitation.claim(old.code, () => 'in')).toBeUndefined();
    expect(invitation.claim(next.code, (rights) => rights)).toEqual({ write: true, scope: 'all' });
  });

  it('is not used up by a device that could not be stored', () => {
    const invitation = new Invitation();
    const { code } = invitation.offer(RIGHTS);
    expect(() => invitation.claim(code, () => { throw new Error('disk full'); })).toThrow('disk full');
    expect(invitation.claim(code, () => 'in')).toBe('in');
  });

  it('keeps only the hash of the code', () => {
    const invitation = new Invitation();
    const { code } = invitation.offer(RIGHTS);
    expect(JSON.stringify(invitation, (_key, value: unknown) => (Buffer.isBuffer(value) ? value.toString('latin1') : value))).not.toContain(code);
  });
});

describe('a request for more', () => {
  const make = () => {
    const told: SourceEvent[] = [];
    return { told, requests: new Requests((event) => told.push(event)) };
  };
  const phone = { id: 'a1', name: 'Phone' };

  it('is there once, waits for an owner who comes later, and is settled once', () => {
    const { told, requests } = make();
    requests.ask(phone);
    requests.ask(phone);
    const asked = { t: 'pair', id: 'a1', device: 'a1', name: 'Phone', scope: 'all' };
    expect(told).toEqual([asked]);
    expect(requests.waiting).toEqual([asked]);
    expect(requests.settle('a1', true)).toBe('all');
    expect(told).toEqual([asked, { t: 'paired', id: 'a1' }]);
    expect(requests.waiting).toEqual([]);
    expect(() => requests.settle('a1', true)).toThrow('error.pairExpired');
    expect(() => requests.settle('nobody', true)).toThrow('error.pairExpired');
  });

  it('is not repeated right after a no', () => {
    const { told, requests } = make();
    requests.ask(phone);
    expect(requests.settle('a1', false)).toBeUndefined();
    expect(() => requests.ask(phone)).toThrow('error.tooFast');
    requests.ask({ id: 'b2', name: 'Tablet' });
    vi.advanceTimersByTime(10 * MINUTE);
    requests.ask(phone);
    expect(told.filter(({ t }) => t === 'pair')).toHaveLength(3);
  });
});
