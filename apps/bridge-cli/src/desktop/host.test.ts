import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import nacl from 'tweetnacl';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WebSocketServer, type WebSocket } from 'ws';
import { officialRelayEndpoints } from '@clawket/bridge-core';
import { selectAgentTarget } from '../agent-inventory.js';
import { createDesktopHost } from './host.js';
import { invite } from './invite.js';
import type { OwnedBridge, Config } from './runtime.js';
import type { Frame } from './transport.js';

let home: string;
let root: string;
let host: ReturnType<typeof createDesktopHost>;
let events: Frame[];
let lost: string[];
const servers: WebSocketServer[] = [];

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(homedir(), 'desktop-')));
  root = join(home, '.clawket');
  mkdirSync(root);
  for (const key of ['HOME', 'USERPROFILE', 'PATH', 'OPENCLAW_HOME', 'PI_CODING_AGENT_DIR']) vi.stubEnv(key, home);
  for (const key of ['OPENCLAW_GATEWAY_TOKEN', 'CLAWDBOT_GATEWAY_TOKEN', 'OPENCLAW_GATEWAY_PASSWORD',
    'CLAWDBOT_GATEWAY_PASSWORD', 'OPENCLAW_GATEWAY_PORT', 'OPENCLAW_CONFIG_PATH']) vi.stubEnv(key, '');
  events = [];
  lost = [];
  host = createDesktopHost((_id, frame) => events.push(frame), id => lost.push(id));
  vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('No network allowed'))));
});

afterEach(async () => {
  await host.close();
  for (const server of servers.splice(0)) {
    for (const client of server.clients) client.terminate();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function listen(accept: (socket: WebSocket, url?: string) => void): Promise<number> {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  servers.push(server);
  server.on('connection', (socket, request) => accept(socket, request.url));
  await once(server, 'listening');
  return (server.address() as { port: number }).port;
}

function save(port: number, backend: 'codex' | 'claude-code' | 'deepseek-harness' = 'codex', preview = false) {
  const path = selectAgentTarget(backend, preview ? ['--preview'] : []).configPath;
  mkdirSync(dirname(path), { recursive: true });
  const data = { device: true, project: home, host: 'not-a-destination.invalid', port,
    command: 'not-installed', token: 'private-token', relay: { ...officialRelayEndpoints(backend),
      gatewayId: 'local-id', relaySecret: 'private-secret' } };
  writeFileSync(path, JSON.stringify(data));
  return path;
}

function reply(socket: WebSocket, id: string, payload: object) {
  socket.send(JSON.stringify({ type: 'res', id, ok: true, payload }));
}

it('discovers all production scopes without reading preview as production or starting an executable', async () => {
  const activity: string[] = [];
  const port = await listen((socket, url) => socket.on('message', raw => {
    const { id, method } = JSON.parse(raw.toString());
    const backend = url?.split('/')[2] ?? '';
    activity.push(backend + ':' + method);
    reply(socket, id, { backend });
  }));
  for (const backend of ['codex', 'claude-code', 'deepseek-harness'] as const) save(port, backend);
  save(port, 'codex', true);
  const rows = await host.inventory();
  expect(rows.map(row => row.backend)).toEqual(['codex', 'claude-code', 'pi', 'deepseek-harness', 'hermes', 'openclaw']);
  expect(rows.filter(row => row.connected)).toHaveLength(3);
  await expect(host.current('codex')).resolves.toEqual(rows.find(row => row.id === 'codex'));
  await expect(host.current('pi')).rejects.toMatchObject({ code: 'disconnected' });
  expect(JSON.stringify(rows)).not.toMatch(/private-|not-a-destination|not-installed/);
  expect(JSON.stringify(rows)).not.toContain(home);
  await host.inventory();
  await host.close();
  expect(activity.sort()).toEqual(['claude-code:connect', 'codex:connect', 'deepseek-harness:connect']);
  expect(fetch).not.toHaveBeenCalled();
});

it('correlates responses, filters unauthenticated events and never replays a write on disconnect', async () => {
  const sent: string[] = [];
  let first: string;
  const port = await listen(socket => socket.on('message', raw => {
    const { id, method } = JSON.parse(raw.toString());
    sent.push(method);
    if (method === 'connect') {
      socket.send(JSON.stringify({ type: 'event', event: 'early' }));
      reply(socket, 'wrong-id', { backend: 'hermes' });
      reply(socket, id, { backend: 'codex' });
    } else if (method === 'sessions.list') first = id;
    else if (method === 'questions.list') {
      reply(socket, id, [{ id: 'q1' }]);
      socket.send(JSON.stringify({ type: 'event', event: 'codex.update', payload: { type: 'tool_call' } }));
      reply(socket, first, [{ key: 's1' }]);
    } else socket.terminate();
  }));
  save(port);
  await host.inventory();
  await expect(Promise.all([host.call('codex', 'sessions.list'), host.call('codex', 'questions.list')]))
    .resolves.toEqual([[{ key: 's1' }], [{ id: 'q1' }]]);
  expect(events).toEqual([{ type: 'event', event: 'codex.update', payload: { type: 'tool_call' } }]);
  await expect(host.call('codex', 'bridge.stop')).rejects.toMatchObject({ code: 'unsupported' });
  await expect(host.call('codex', 'chat.send', { text: 'x'.repeat(8 * 1024 * 1024) }))
    .rejects.toMatchObject({ code: 'frame_too_large' });
  await expect(host.call('codex', 'chat.send')).rejects.toMatchObject({ code: 'disconnected' });
  await expect(host.current('codex')).rejects.toMatchObject({ code: 'disconnected' });
  await host.inventory();
  expect(lost).toEqual(['codex']);
  expect(sent).toEqual(['connect', 'sessions.list', 'questions.list', 'chat.send', 'connect']);
});

it('names a refusal only for an exact pre-dispatch sentence of a coding send', async () => {
  const held = 'This conversation is in use by Codex on your computer. Send again when it is idle there.';
  const port = await listen((socket, url) => socket.on('message', raw => {
    const { id, method, params } = JSON.parse(raw.toString());
    if (method === 'connect') reply(socket, id, { backend: url?.split('/')[2] });
    else socket.send(JSON.stringify({ type: 'res', id, ok: false, error: { message: params.reason } }));
  }));
  for (const backend of ['codex', 'claude-code', 'deepseek-harness'] as const) save(port, backend);
  await host.inventory();
  for (const backend of ['codex', 'claude-code']) {
    await expect(host.call(backend, 'chat.send', { reason: held })).rejects.toMatchObject({ code: 'send_in_use', message: 'send_in_use' });
  }
  await expect(host.call('codex', 'chat.send', { reason: 'This older conversation is stored compressed. Update Node.js on your computer to 22.15 or later, restart Clawket there, then send again.' }))
    .rejects.toMatchObject({ code: 'send_node_outdated' });
  for (const [backend, method, reason, code] of [
    // The same words elsewhere, or near-identical ones, prove nothing about a send.
    ['codex', 'chat.queue', held, 'request_failed'],
    ['codex', 'chat.history', held, 'request_failed'],
    ['deepseek-harness', 'chat.send', held, 'request_failed'],
    ['codex', 'chat.send', held + ' /Users/private', 'request_failed'],
    ['codex', 'chat.send', 'send_in_use', 'in_use'],
    ['codex', 'chat.send', 'Codex request timed out', 'request_failed'],
  ]) {
    await expect(host.call(backend, method, { reason })).rejects.toMatchObject({ code, message: code });
  }
});

it('keeps the verified socket and pending writes during local congestion, then retires a failed probe', async () => {
  const held: Array<() => void> = [];
  let probes = 0;
  let connections = 0;
  const port = await listen(socket => {
    connections++;
    socket.on('message', raw => {
      const { id, method } = JSON.parse(raw.toString());
      if (method === 'connect') reply(socket, id, { backend: 'codex' });
      else if (method === 'health') reply(socket, id, { backend: ++probes === 1 ? 'codex' : 'pi' });
      else held.push(() => reply(socket, id, { runId: 'r' }));
    });
  });
  save(port);
  await host.inventory();
  const clock = vi.spyOn(Date, 'now');
  const start = Date.now();
  const writes = Promise.allSettled(Array.from({ length: 15 }, () => host.call('codex', 'chat.send')));
  try {
    await expect(host.call('codex', 'chat.send')).rejects.toMatchObject({ code: 'busy' });
    clock.mockReturnValue(start + 21000);
    expect((await host.inventory()).find(row => row.id === 'codex')?.connected).toBe(true);
    await expect(host.current('codex')).resolves.toMatchObject({ connected: true });
    expect([connections, probes, held.length]).toEqual([1, 1, 15]);
    expect(lost).toEqual([]);
    for (const done of held) done();
    expect((await writes).every(result => result.status === 'fulfilled')).toBe(true);
    clock.mockReturnValue(start + 42000);
    await expect(host.current('codex')).rejects.toMatchObject({ code: 'unverified' });
    expect(lost).toEqual(['codex']);
  } finally {
    clock.mockRestore();
  }
});

it('rejects a mismatched endpoint without overwriting state, stopping it or disclosing errors', async () => {
  const port = await listen(socket => socket.on('message', raw => {
    const { id } = JSON.parse(raw.toString());
    reply(socket, id, { backend: 'pi', secret: 'private-secret' });
  }));
  const path = save(port);
  const before = readFileSync(path, 'utf8');
  await expect(host.start('codex')).rejects.toMatchObject({ code: 'unverified', message: 'unverified' });
  expect(readFileSync(path, 'utf8')).toBe(before);
  await expect(host.invite('codex')).rejects.toMatchObject({ code: 'disconnected' });
  expect(lost).toEqual([]);
  expect(fetch).not.toHaveBeenCalled();
});

it('refreshes a CLI-owned Relay invitation once without replacing the owner, reusing codes or exposing secrets', async () => {
  const port = await listen(socket => socket.on('message', raw => {
    const { id } = JSON.parse(raw.toString());
    reply(socket, id, { backend: 'codex' });
  }));
  const path = save(port);
  const before = readFileSync(path, 'utf8');
  await host.inventory();
  const { registryUrl, relayUrl } = officialRelayEndpoints('codex');
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ gatewayId: 'local-id', relayUrl, accessCode: 'fresh' }));
  const [a, b] = await Promise.all([host.invite('codex'), host.invite('codex')]);
  expect(a).toEqual(b);
  expect(a.code).toBeUndefined();
  expect(JSON.parse(a.qr)).toMatchObject({ s: registryUrl, v: 2, b: 'codex', a: 'fresh', g: 'local-id' });
  expect(a.qr).not.toContain('private');
  expect(readFileSync(path, 'utf8')).toBe(before);
  expect(fetch).toHaveBeenCalledExactlyOnceWith(registryUrl + '/v1/pair/access-code', expect.objectContaining({ redirect: 'error' }));
  const external = { ...JSON.parse(before), relay: { ...JSON.parse(before).relay, registryUrl: 'https://custom.invalid' } };
  await expect(invite('codex', external)).rejects.toMatchObject({ code: 'unsupported' });
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('leaves a stopped custom Relay configuration with its original CLI', async () => {
  const port = await listen(() => {});
  await new Promise<void>(resolve => servers.pop()!.close(() => resolve()));
  const path = save(port);
  const config = JSON.parse(readFileSync(path, 'utf8'));
  config.relay.registryUrl = 'https://custom.invalid';
  const saved = JSON.stringify(config);
  writeFileSync(path, saved);
  await expect(host.start('codex')).rejects.toMatchObject({ code: 'unsupported' });
  expect(readFileSync(path, 'utf8')).toBe(saved);
  expect(fetch).not.toHaveBeenCalled();
});

it('negotiates the six-digit protocol only with a ready responder and falls back to QR when unavailable', async () => {
  const config = { device: true, displayName: 'Codex' } as Config;
  const owner = { config, relayReady: vi.fn(async relay => { config.relay = relay; }) } as unknown as OwnedBridge;
  const { relayUrl } = officialRelayEndpoints('codex');
  const registration = { relayUrl, gatewayId: 'gateway', relaySecret: 'private-secret', accessCode: 'fresh' };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(registration)).mockResolvedValueOnce(Response.json({
    sessionId: 'ps_' + 'a'.repeat(64), expiresAt: new Date(Date.now() + 10000).toISOString(),
    capabilities: ['pairing.secure-short-code.v2'],
  }));
  const first = await invite('codex', config, owner);
  expect(first.code).toMatch(/^\d{6}$/);
  expect(first.qr).not.toContain('private-secret');
  expect(config.relay?.invitation?.qrPayload).toEqual(first.qr);
  expect(String(vi.mocked(fetch).mock.calls[1][1]?.body)).not.toContain(first.qr);
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ ...registration, accessCode: 'new' }))
    .mockResolvedValueOnce(new Response('', { status: 404 }));
  const second = await invite('codex', config, owner);
  expect(second.code).toBeUndefined();
  expect(JSON.parse(second.qr).a).toEqual('new');
});

it('authenticates Hermes on loopback and rejects degraded Hermes API health', async () => {
  let healthy = false;
  const port = await listen((socket, url) => {
    if (url !== '/v1/hermes/ws?token=local') return socket.close();
    socket.send(JSON.stringify({ type: 'event', event: 'health', payload: { mode: 'hermes' } }));
    socket.on('message', raw => reply(socket, JSON.parse(raw.toString()).id, { status: 'ok', hermesApiReachable: healthy }));
  });
  writeFileSync(join(root, 'hermes-bridge.json'), JSON.stringify({ port, token: 'local' }));
  await expect(host.start('hermes')).rejects.toMatchObject({ code: 'unavailable' });
  healthy = true;
  await expect(host.start('hermes')).resolves.toMatchObject({ connected: true });
});

it('waits for explicit OpenClaw opt-in and signs the Gateway challenge with its own persistent key', async () => {
  const ts = Date.now();
  const identities: string[] = [];
  const port = await listen(socket => {
    socket.send(JSON.stringify({ type: 'event', event: 'connect.challenge', payload: { ts, nonce: 'test' } }));
    socket.on('message', raw => {
      const { id, params: { client, device, scopes, auth } } = JSON.parse(raw.toString());
      const proof = ['v3', device.id, client.id, 'ui', 'operator', scopes.join(','), ts,
        'local', 'test', client.platform, client.deviceFamily].join('|');
      if (auth.token !== 'local' || !nacl.sign.detached.verify(Buffer.from(proof),
        Buffer.from(device.signature, 'base64url'), Buffer.from(device.publicKey, 'base64url'))) return socket.close();
      identities.push(device.id);
      reply(socket, id, { type: 'hello-ok' });
    });
  });
  vi.stubEnv('OPENCLAW_GATEWAY_PORT', String(port));
  vi.stubEnv('OPENCLAW_GATEWAY_TOKEN', 'local');
  await host.inventory();
  expect(identities).toHaveLength(0);
  await host.start('openclaw');
  await host.close();
  host = createDesktopHost(() => {});
  await host.inventory();
  expect(identities).toHaveLength(2);
  expect(identities[0]).toBe(identities[1]);
});

// A real child using Pi's JSONL transport. No native installation or credential is used.
function installPi() {
  const windows = process.platform === 'win32';
  const script = windows ? join(home, 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
    : join(home, 'pi.cjs');
  mkdirSync(dirname(script), { recursive: true });
  writeFileSync(script, readFileSync(new URL('../../scripts/fixtures/desktop-pi.cjs', import.meta.url)));
  if (windows) writeFileSync(join(home, 'pi.cmd'), '');
  else symlinkSync(script, join(home, 'pi'));
}

it('starts the bundled Pi service, reuses one owner and carries an interactive turn through real sockets', async () => {
  installPi();
  const project = join(home, 'demo');
  mkdirSync(project);
  await expect(host.start('pi')).rejects.toMatchObject({ code: 'project_required' });
  const [row, second] = await Promise.all([host.start('pi', project), host.start('pi', project)]);
  expect(row).toMatchObject({ connected: true, id: expect.stringMatching(/^pi:[a-f0-9]{16}$/), project: 'demo' });
  expect(row).toEqual(second);
  const { id } = row;
  const [{ key: sessionKey }] = await host.call(id, 'sessions.list') as { key: string }[];
  const path = selectAgentTarget('pi', ['--project', project]).configPath;
  const lock = join(dirname(path), 'sessions', 'owner.lock');
  const saved = readFileSync(path, 'utf8');
  expect(JSON.parse(saved)).toMatchObject({ host: '127.0.0.1' });
  const other = createDesktopHost(() => {});
  try {
    expect(await other.inventory()).toContainEqual(row);
    const input = { sessionKey, text: 'hello', idempotencyKey: 'once-only' };
    const receipt = await host.call(id, 'chat.send', input);
    const updates = () => events.map(event => (event.payload as { type: string }).type);
    await vi.waitFor(() => expect(updates()).toContain('question_requested'));
    expect(updates()).toEqual(expect.arrayContaining(['run_started', 'tool_call', 'tool_call_update']));
    expect(await other.call(id, 'questions.list', { sessionKey })).toMatchObject([{ kind: 'select', title: 'Color?' }]);
    await other.call(id, 'questions.respond', { sessionKey, questionId: 'question', value: 'blue' });
    await vi.waitFor(() => expect(updates()).toContain('run_finished'));
    expect(updates()).toEqual(expect.arrayContaining(['question_resolved', 'agent_message_chunk']));
    await expect(other.call(id, 'chat.send', input)).resolves.toEqual(receipt);
    expect(updates().filter(value => value === 'run_started')).toHaveLength(1);
  } finally { await other.close(); }
  expect(existsSync(lock)).toBe(true);
  expect(readFileSync(path, 'utf8')).toBe(saved);
  await expect(host.call(id, 'health')).resolves.toMatchObject({ backend: 'pi' });
  await host.close();
  expect(existsSync(lock)).toBe(false);
  host = createDesktopHost(() => {});
  expect(await host.inventory()).toContainEqual(expect.objectContaining({ id, connected: false, issue: 'stopped' }));
  await expect(host.start(id)).resolves.toEqual(row);
  expect(readFileSync(path, 'utf8')).toBe(saved);
  expect(fetch).not.toHaveBeenCalled();
}, 20000);

it.each(['hermes','openclaw'] as const)('registers a separate %s desktop owner only on explicit invitation', async backend => {
  const { registryUrl, relayUrl } = officialRelayEndpoints(backend);
  const key = backend === 'hermes' ? 'bridgeId' : 'gatewayId';
  const result = { [key]: 'sample', relaySecret:'private-secret', relayUrl, accessCode:'temporary' };
  vi.mocked(fetch).mockResolvedValueOnce(Response.json(result));
  const ready = vi.fn();
  const owners = { useCli: () => false, previous: () => undefined, ready } as unknown as
    import('./gateway-owner.js').GatewayOwners;
  const invitation = await invite(backend, undefined, undefined, owners);
  expect(vi.mocked(fetch).mock.calls[0][0]).toBe(registryUrl + (backend === 'hermes' ? '/v1/hermes' : '/v1') + '/pair/register');
  expect(ready).toHaveBeenCalledWith(backend, { registryUrl, relayUrl, relaySecret:'private-secret', gatewayId:'sample' });
  expect(invitation.qr).toContain('temporary');
  expect(invitation.qr).not.toContain('private-secret');
  expect(existsSync(join(root,backend === 'hermes' ? 'hermes-relay.json' : 'bridge-cli.json'))).toBe(false);
});
