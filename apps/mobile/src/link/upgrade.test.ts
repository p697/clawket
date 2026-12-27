import type { LinkJoin, LinkJoined, LinkOffer } from '@clawket/agent-protocol';
import type { LinkRef } from '@clawket/inbox';
import { toBase64Url } from '@clawket/link/dh';
import { linkOperations } from '../connection/adapters/link-upgrade';
import { Upgrades } from './upgrade';

const offer: LinkOffer = {
  v: 1, name: 'Studio', agent: 'hermes', key: toBase64Url(new Uint8Array(32).fill(1)),
  room: toBase64Url(new Uint8Array(16).fill(2)), relay: 'https://relay.example', near: [],
};
const device = { id: 'l0123456789abcdef', key: toBase64Url(new Uint8Array(32).fill(3)) };
const ok: LinkJoined = { ok: true, id: 'phone', write: false, scope: [{ agent: 'hermes' }] };

function fixture() {
  const records = new Map<string, string>();
  const vault = { device: jest.fn(async () => device), links: jest.fn(async (): Promise<LinkRef[]> => []) };
  const upgrades = new Upgrades(vault, {
    getItem: async id => records.get(id) ?? null, setItem: async (id, value) => { records.set(id, value); },
  });
  const request = jest.fn(async (method: string, _params: Record<string, unknown>): Promise<unknown> =>
    method === 'bridge.link.offer' ? offer : ok);
  const operations = linkOperations(request);
  const input = { source: 'cold', agent: 'hermes', device: 'Phone', operations, current: jest.fn(() => true),
    verify: jest.fn(async (_link: LinkRef): Promise<'active' | 'stranger' | 'later'> => 'active') };
  return { input, upgrades, request, vault };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

it.each(['hermes', 'openclaw', 'pi', 'codex', 'claude-code', 'deepseek-harness'])(
  '%s only asks for a phone grant and waits for the offered computer to authenticate', async agent => {
    const { upgrades, input, request } = fixture();
    request.mockResolvedValueOnce({ ...offer, agent });
    expect(await upgrades.run({ ...input, agent })).toBe('active');
    expect(request.mock.calls).toEqual([
      ['bridge.link.offer', { v: 1 }],
      ['bridge.link.join', { v: 1, key: device.key, name: 'Phone', kind: 'phone' }],
    ]);
    expect(input.verify).toHaveBeenCalledWith(expect.objectContaining({ pub: offer.key, room: offer.room, key: device.key }));
  },
);

it('does not switch computers, open an Agent or invent a scope if the old bridge gives an unrelated answer', async () => {
  const { input, upgrades, request, vault } = fixture();
  for (const result of [{}, { ...offer, agent: 'codex' }, { ...offer, relay: 'http://untrusted' }]) {
    request.mockResolvedValueOnce(result);
    expect(await upgrades.run(input)).toBe('later');
  }
  expect(vault.device).not.toHaveBeenCalled();
  expect(input.verify).not.toHaveBeenCalled();
});

it('reuses the public key for one retry of a join whose answer was lost', async () => {
  const { input, upgrades, request } = fixture();
  request.mockResolvedValueOnce(offer).mockRejectedValueOnce(new Error('lost'));
  expect(await upgrades.run(input)).toBe('active');
  expect(request.mock.calls[1]).toEqual(request.mock.calls[2]);
  expect(request).toHaveBeenCalledTimes(3);
});

it('lets the engine start but stops waiting after thirty seconds', async () => {
  const { input, upgrades, request } = fixture();
  request.mockResolvedValue({ ok: false, reason: 'not_ready' });
  const running = upgrades.run(input);
  await jest.advanceTimersByTimeAsync(31_000);
  expect(await running).toBe('later');
  expect(request).toHaveBeenCalledTimes(31);
  expect(input.verify).not.toHaveBeenCalled();
});

it('honors the full 24 hours after a disabled reply', async () => {
  const { input, upgrades, request } = fixture();
  request.mockResolvedValueOnce({ ok: false, reason: 'disabled' });
  expect(await upgrades.run(input)).toBe('disabled');
  jest.advanceTimersByTime(86_399_999);
  expect(await upgrades.run(input)).toBe('disabled');
  expect(request).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(1);
  expect(await upgrades.run(input)).toBe('active');
});

it('never rejoins after an explicit removal or a stranger verdict on the new path', async () => {
  for (const failure of ['removed', 'stranger']) {
    const { input, upgrades, request, vault } = fixture();
    if (failure === 'removed') request.mockResolvedValueOnce(offer).mockResolvedValueOnce({ ok: false, reason: failure });
    else input.verify.mockResolvedValueOnce('stranger');
    expect(await upgrades.run(input)).toBe(failure);
    expect(await upgrades.run(input)).toBe('removed');
    expect(vault.device).toHaveBeenCalledTimes(1);
  }
});

it('does not finish a grant over a retired adapter', async () => {
  const { input, upgrades, request } = fixture();
  input.current.mockReturnValueOnce(true).mockReturnValue(false);
  expect(await upgrades.run(input)).toBe('later');
  expect(request).toHaveBeenCalledTimes(1);
  expect(input.verify).not.toHaveBeenCalled();
});

it('serializes two scopes without coalescing grants or replacing the live computer', async () => {
  const { input, upgrades, vault } = fixture();
  let inFlight = 0;
  let maximum = 0;
  input.operations.join = jest.fn(async (_p: LinkJoin) => {
    maximum = Math.max(maximum, ++inFlight);
    await Promise.resolve();
    inFlight--;
    return ok;
  });
  vault.links.mockResolvedValue([{ ...device, pub: offer.key, name: 'Home', room: offer.room,
    relay: offer.relay, invited: offer.relay, near: [] }]);
  expect(await Promise.all([upgrades.run(input), upgrades.run({ ...input, source: 'cother' })])).toEqual(['active', 'active']);
  expect(maximum).toBe(1);
  expect(input.operations.join).toHaveBeenCalledTimes(2);
  expect(input.verify).not.toHaveBeenCalled();
});
