import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { inviteAgent, registerAgent } from './agent-pairing.js';

const REGISTRY = 'https://registry.example';
const saved = { registryUrl: REGISTRY, relayUrl: 'wss://relay.example/ws', gatewayId: 'saved-id', relaySecret: 'saved-secret' };
const fresh = { relayUrl: 'wss://relay.example/ws', gatewayId: 'new-id', relaySecret: 'new-secret', accessCode: 'NEW234' };
const fetchMock = vi.fn();
const gone = () => Response.json({ error: { code: 'GATEWAY_NOT_FOUND', message: 'gone' } }, { status: 404 });
const paths = () => fetchMock.mock.calls.map(([url]) => String(url).replace(`${REGISTRY}/v1/pair/`, ''));
const register = () => registerAgent({ name: 'Codex', registryUrl: REGISTRY, previous: saved, displayName: 'Codex · Studio', confirmMs: 0 });

beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => vi.unstubAllGlobals());

it('keeps a registration the Registry still knows', async () => {
  fetchMock.mockImplementation(async () => Response.json({ accessCode: 'ABC234' }));
  await expect(register()).resolves.toMatchObject({ gatewayId: 'saved-id', relaySecret: 'saved-secret', accessCode: 'ABC234' });
  expect(paths()).toEqual(['access-code']);
});

it('registers again by itself once the registration is confirmed gone', async () => {
  fetchMock.mockImplementation(async (url: string) => url.endsWith('/register') ? Response.json(fresh) : gone());
  await expect(register()).resolves.toMatchObject(fresh);
  expect(paths()).toEqual(['access-code', 'access-code', 'register']);
});

it('keeps the registration when the first 404 was only a delay', async () => {
  fetchMock.mockImplementationOnce(async () => gone()).mockImplementation(async () => Response.json({ accessCode: 'ABC234' }));
  await expect(register()).resolves.toMatchObject({ gatewayId: 'saved-id' });
  expect(paths()).toEqual(['access-code', 'access-code']);
});

it.each([[401, 'UNAUTHORIZED'], [404, undefined], [429, 'RATE_LIMITED'], [503, 'GATEWAY_NOT_FOUND']])('never replaces a registration on HTTP %s %s', async (status, code) => {
  fetchMock.mockImplementation(async () => Response.json(code ? { error: { code } } : {}, { status }));
  await expect(register()).rejects.toThrow(`Codex Registry returned HTTP ${status}`);
  expect(paths()).toEqual(['access-code']);
});

it('returns a code and a link whose secrets stay in the fragment', async () => {
  const sessionId = `ps_${'a'.repeat(64)}`;
  fetchMock.mockImplementation(async () => Response.json({ sessionId, expiresAt: '2099-01-01T00:00:00Z', pairingUrl: `${REGISTRY}/pair/${sessionId}`, capabilities: ['pairing.secure-short-code.v2'] }));
  const invited = await inviteAgent('Codex', REGISTRY, fresh, '{"secret":"payload"}');
  expect(invited?.code).toMatch(/^\d{6}$/);
  const link = new URL(invited!.link!), hash = new URLSearchParams(link.hash.slice(1));
  expect(link.search).toBe(''); expect(hash.get('c')).toBe(invited!.code); expect(hash.get('k')).toMatch(/^[\w-]{43}$/);
  expect(new URL(invited!.linkOnly!).hash).toBe(`#k=${hash.get('k')}`);
  const sent = String(fetchMock.mock.calls[0][1].body);
  for (const secret of [invited!.code, hash.get('k')!, 'payload']) expect(sent).not.toContain(secret);
});
