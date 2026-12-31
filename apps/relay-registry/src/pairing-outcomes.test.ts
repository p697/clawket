import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from '@clawket/shared';
import type { RegistryBackend } from './backend-policy';
import worker from './index';

vi.mock('cloudflare:workers', () => ({ DurableObject: class {} }));

const fetchHandler = worker.fetch as (request: Request, env: unknown) => Promise<Response>;
const NOW = 1_767_139_200_000;
const SEALED = { nonce: 'A'.repeat(32), ciphertext: 'B'.repeat(32) };

/** Drops keys when their time is up, as KV does; a code that lapsed is a missing key, not an old one. */
class ExpiringKV {
  readonly map = new Map<string, { value: string; until: number }>();
  async get(key: string) {
    const entry = this.map.get(key);
    return entry && entry.until > Date.now() ? entry.value : null;
  }
  async put(key: string, value: string, options?: { expirationTtl?: number }) {
    this.map.set(key, { value, until: Date.now() + (options?.expirationTtl ?? 1e9) * 1000 });
  }
  async delete(key: string) { this.map.delete(key); }
}

type Counted = { indexes: string[]; blobs: string[] };

function registry(backend: RegistryBackend, shared: { index?: ExpiringKV; counts?: Counted[] } = {}) {
  const kv = new ExpiringKV();
  const env = {
    RELAY_BACKEND: backend, ROUTES_KV: kv, HERMES_ROUTES_KV: kv,
    RELAY_REGION_MAP: JSON.stringify({ us: 'wss://relay.example.com/ws' }),
    PAIR_REGISTER_LIMITER: { getByName: () => ({ consume: async () => ({ allowed: true }) }) },
    ...(backend === 'hermes' ? {} : { PAIRING_TICKET_SECRET: `ticket-secret-of-${backend}-that-is-long-enough` }),
    RELAY_SYNC_SERVICE: { fetch: async () => Response.json({ capabilities: ['pairing.secure-short-code.v2'] }) },
    ...(shared.index ? { PAIR_CODE_INDEX: shared.index, PAIR_CODE_INDEX_SECRET: 'one-index-secret-for-every-registry' } : {}),
    ...(shared.counts ? { PAIR_COUNTS: { writeDataPoint: (point: Counted) => { shared.counts!.push(point); } } } : {}),
  };
  const hermes = backend === 'hermes';
  const base = hermes ? '/v1/hermes/pair' : '/v1/pair';
  const principal = hermes ? 'bridgeId' : 'gatewayId';
  const call = async (path: string, body?: object, source = '203.0.113.1', headers: Record<string, string> = {}) => {
    const response = await fetchHandler(new Request(`https://registry.example.com${path}`, body ? {
      method: 'POST', headers: { 'cf-connecting-ip': source }, body: JSON.stringify(body),
    } : { headers }), env);
    const text = await response.text();
    return { status: response.status, headers: response.headers, text, body: (() => { try { return JSON.parse(text); } catch { return null; } })() };
  };
  return {
    kv, call,
    register: async () => (await call(`${base}/register`, { displayName: 'Studio Mac' })).body as Record<string, string>,
    refresh: async (registered: Record<string, string>) => (await call(`${base}/access-code`, {
      [principal]: registered[principal], relaySecret: registered.relaySecret,
    })).body as Record<string, string>,
    invite: async (registered: Record<string, string>, code = '123456') => (await call('/v1/pair/session', {
      [principal]: registered[principal], relaySecret: registered.relaySecret, linkPayload: SEALED,
      ...(hermes ? {} : { codePayload: SEALED, codeHash: await sha256Hex(`LEGACY${code}`), shortCodeHash: await sha256Hex(code) }),
    })).body as { sessionId: string; pairingUrl: string; capabilities: string[]; expiresAt: string },
    claim: (registered: Record<string, string>, accessCode = registered.accessCode) =>
      call(`${base}/claim`, { [principal]: registered[principal], accessCode }),
    /** What a phone does with a typed code. */
    type: async (code: string, source?: string) => hermes
      ? call('/v1/hermes/pair/claim-code', { accessCode: code }, source)
      : call('/v2/pair/session/resolve', { codeHash: await sha256Hex(code) }, source),
  };
}

const errorOf = (answer: { status: number; body: { error?: object } | null }) => ({ status: answer.status, ...answer.body?.error });

afterEach(() => { vi.useRealTimers(); });

describe.each(['openclaw', 'codex', 'claude-code', 'pi', 'deepseek-harness', 'local-model'] as const)('%s typed code', backend => {
  const missing = { status: 404, code: 'PAIRING_SESSION_NOT_FOUND', message: 'Pairing code is invalid or expired' };

  it('says used, replaced or lapsed without changing the status, code or message', async () => {
    vi.useFakeTimers({ now: NOW });
    const service = registry(backend);
    const registered = await service.register();
    await service.invite(registered, '111111');
    expect((await service.type('111111')).status).toBe(200);
    expect((await service.claim(registered)).status).toBe(200);
    expect(errorOf(await service.type('111111'))).toEqual({ ...missing, reason: 'used' });
    expect(errorOf(await service.claim(registered))).toMatchObject({ status: 409, code: 'ACCESS_CODE_REQUIRED', reason: 'used' });

    const second = { ...registered, ...await service.refresh(registered) };
    const link = await service.invite(second, '222222');
    const third = { ...registered, ...await service.refresh(registered) };
    expect(errorOf(await service.type('222222', '203.0.113.2'))).toEqual({ ...missing, reason: 'expired' });
    expect(errorOf(await service.call(`/v1/pair/session/${link.sessionId}`))).toMatchObject({ status: 404, reason: 'expired' });
    expect(errorOf(await service.claim(second))).toMatchObject({ status: 401, code: 'UNAUTHORIZED', reason: 'expired' });
    expect(errorOf(await service.claim(third, 'AAAAAA'))).toMatchObject({ status: 401, code: 'UNAUTHORIZED', reason: 'not_found' });

    await service.invite(third, '333333');
    vi.setSystemTime(NOW + 19 * 60_000);
    expect((await service.type('333333', '203.0.113.3')).status).toBe(200);
    vi.setSystemTime(NOW + 21 * 60_000);
    expect(errorOf(await service.type('333333', '203.0.113.3'))).toEqual({ ...missing, reason: 'expired' });
    vi.setSystemTime(NOW + 25 * 60 * 60_000);
    // A day later nothing is remembered, and without the index nothing is claimed about it.
    expect(errorOf(await service.type('333333', '203.0.113.4'))).toEqual(missing);
  });
});

describe('codes of another Agent', () => {
  it('names the other backend in both directions, and only calls a code unknown when the index can tell', async () => {
    const index = new ExpiringKV();
    const codex = registry('codex', { index }); const hermes = registry('hermes', { index }); const pi = registry('pi', { index });
    await codex.invite(await codex.register(), '428613');
    const assistant = await hermes.register();
    expect(errorOf(await pi.type('428613'))).toMatchObject({ status: 404, reason: 'other_backend', backend: 'codex' });
    expect(errorOf(await hermes.type('428613'))).toEqual({
      status: 404, code: 'PAIRING_CODE_NOT_FOUND', message: 'Pairing code is invalid or expired', reason: 'other_backend', backend: 'codex',
    });
    expect(errorOf(await pi.type(assistant.accessCode))).toMatchObject({ reason: 'other_backend', backend: 'hermes' });
    expect(errorOf(await pi.type('999999'))).toMatchObject({ status: 404, reason: 'not_found' });
    expect(errorOf(await registry('pi').type('428613'))).not.toHaveProperty('reason');
    // The hint did not spend the code.
    expect((await codex.type('428613')).status).toBe(200);
  });

  it('also knows the longer code an earlier Bridge shows, instead of calling it unknown', async () => {
    const index = new ExpiringKV();
    const codex = registry('codex', { index }); const openclaw = registry('openclaw', { index });
    const registered = await codex.register();
    const codeHash = await sha256Hex('ABCDEFGHJKMN');
    await codex.call('/v1/pair/session', {
      gatewayId: registered.gatewayId, relaySecret: registered.relaySecret, codeHash, linkPayload: SEALED, codePayload: SEALED,
    });
    expect(errorOf(await openclaw.call('/v1/pair/session/resolve', { codeHash }))).toMatchObject({
      status: 404, code: 'PAIRING_SESSION_NOT_FOUND', reason: 'other_backend', backend: 'codex',
    });
    expect((await codex.call('/v1/pair/session/resolve', { codeHash })).status).toBe(200);
  });

  it('gives one source a single hint budget across all Registries and keeps the ordinary limit', async () => {
    const index = new ExpiringKV();
    const services = (['openclaw', 'codex', 'pi'] as const).map(backend => registry(backend, { index }));
    const owner = registry('claude-code', { index });
    await owner.invite(await owner.register(), '700700');
    const answers = [];
    for (const service of services) for (let attempt = 0; attempt < 2; attempt += 1) answers.push(errorOf(await service.type('700700')));
    expect(answers.map(answer => 'reason' in answer)).toEqual([true, true, true, true, true, false]);
    for (let attempt = 0; attempt < 3; attempt += 1) await services[0].type('700700');
    expect(errorOf(await services[0].type('700700'))).toEqual({
      status: 429, code: 'PAIRING_CODE_RATE_LIMITED', message: 'Too many pairing code attempts. Try again later.',
    });
  });

  it('stores neither the code nor anything about the computer in the shared index', async () => {
    const index = new ExpiringKV();
    const service = registry('codex', { index });
    const registered = await service.register();
    const link = await service.invite(registered, '428613');
    const [[key, entry], ...rest] = [...index.map];
    expect(rest).toEqual([]);
    expect(entry.value).toBe('codex');
    for (const secret of ['428613', await sha256Hex('428613'), registered.gatewayId, link.sessionId]) expect(key).not.toContain(secret);
    expect(entry.until).toBeLessThanOrEqual(Date.parse(link.expiresAt) + 1_000);
  });

  it('pairs normally when remembering, indexing or counting fails', async () => {
    const service = registry('hermes', { index: { get: async () => { throw new Error('down'); }, put: async () => { throw new Error('down'); } } as never });
    const put = service.kv.put.bind(service.kv);
    vi.spyOn(service.kv, 'put').mockImplementation(async (key, ...rest) => {
      if (key.startsWith('pair-code-fate:')) throw new Error('down');
      return put(key, ...rest);
    });
    const registered = await service.register();
    expect((await service.type(registered.accessCode)).status).toBe(200);
    expect(errorOf(await service.type('AAAAAA'))).not.toHaveProperty('reason');
  });
});

it.each(['openclaw', 'hermes'] as const)('keeps every %s answer when what became of a code cannot be read', async backend => {
  const service = registry(backend);
  const registered = await service.register();
  const get = service.kv.get.bind(service.kv);
  vi.spyOn(service.kv, 'get').mockImplementation(async key => {
    if (key.startsWith('pair-code-fate:')) throw new Error('down');
    return get(key);
  });
  expect(errorOf(await service.type(backend === 'hermes' ? 'AAAAAA' : '999999'))).toEqual({
    status: 404, code: backend === 'hermes' ? 'PAIRING_CODE_NOT_FOUND' : 'PAIRING_SESSION_NOT_FOUND',
    message: 'Pairing code is invalid or expired',
  });
  expect(errorOf(await service.claim(registered, 'AAAAAA'))).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  const page = await service.call(`/pair/ps_${'a'.repeat(64)}`);
  expect(page.status).toBe(404);
  expect(page.text).toContain('This link has expired');
});

describe('Hermes links', () => {
  it('opens once, names its end, and still offers the directly claimed code', async () => {
    const service = registry('hermes');
    const registered = await service.register();
    const link = await service.invite(registered);
    expect(link.pairingUrl).toBe(`https://registry.example.com/pair/${link.sessionId}`);
    expect(link.capabilities).toEqual([]);
    expect((await service.call(`/v1/pair/session/${link.sessionId}`)).body).toMatchObject({ encryptedPayload: SEALED, displayName: 'Studio Mac' });
    expect((await service.type(registered.accessCode)).status).toBe(200);
    expect(errorOf(await service.type(registered.accessCode))).toMatchObject({ status: 404, code: 'PAIRING_CODE_NOT_FOUND', reason: 'used' });
    expect(errorOf(await service.call(`/v1/pair/session/${link.sessionId}`))).toMatchObject({ status: 404, reason: 'used' });
    const wrong = await service.call('/v1/pair/session', { bridgeId: registered.bridgeId, relaySecret: 'wrong', linkPayload: SEALED });
    expect(wrong.status).toBe(401);
    expect((await service.call('/.well-known/apple-app-site-association')).status).toBe(200);
    expect((await service.call('/.well-known/assetlinks.json')).status).toBe(200);
  });
});

describe('counts', () => {
  it('writes fixed words for every stage and nothing that identifies a code or a computer', async () => {
    const counts: Counted[] = [];
    const service = registry('hermes', { counts });
    const registered = await service.register();
    const next = await service.refresh(registered);
    await service.type(registered.accessCode);
    await service.type(next.accessCode);
    await service.type('AAAAAA');
    expect(counts.map(({ blobs }) => blobs)).toEqual([
      ['created', 'hermes', ''], ['created', 'hermes', ''], ['replaced', 'hermes', ''],
      ['failed', 'hermes', 'expired'], ['claimed', 'hermes', ''], ['failed', 'hermes', 'unknown'],
    ]);
    expect(counts.every(({ indexes }) => indexes.length === 1 && indexes[0] === 'hermes')).toBe(true);
  });
});
