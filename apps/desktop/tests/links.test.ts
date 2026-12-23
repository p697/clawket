import { describe, it, expect, vi } from 'vitest';
import { Chat } from '../src/chat';
import { invitation, privateAddress, projectHistory } from '../src/links';
import type { Host, Thread, Workspace } from '../src/model';

vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces: () => ({ test: [{ address: '127.0.0.1', internal: false }] }),
}));
const host: Host = {
  inventory: async () => [
    { id: 'codex', backend: 'codex', installed: true, label: 'Codex', connected: true },
  ],
  call: async (_id, method, params) => {
    if (method === 'sessions.list')
      return [
        { key: 'a', title: 'A' },
        { key: 'b', title: 'B' },
      ];
    if (method === 'chat.history')
      return { key: params.sessionKey, messages: [{ id: 'm', text: 'Hi', role: 'assistant' }] };
    if (method === 'chat.send') return { runId: 'ack' };
    return [];
  },
  start: async () => {
    throw Error();
  },
  invite: async () => {
    throw Error();
  },
  close: async () => {},
};
function desktop(service = host) {
  const chat = new Chat(service, { pickDirectory: async () => undefined, openBrowser: () => {} });
  return { chat, request: (op: string, p = {}) => chat.handle(chat.access.owner, { op, ...p }, '') };
}
describe('nearby devices over pinned TLS', () => {
  it('rejects arbitrary hosts and invalid invitations', () => {
    for (const x of ['8.8.8.8', '169.254.169.254', '0.0.0.0', '10.0.0.1.example', 'localhost', ''])
      expect(privateAddress(x)).toBe(false);
    for (const x of ['192.168.0.2', '100.64.0.1', '10.11.0.1']) expect(privateAddress(x)).toBe(true);
    expect(() => invitation('https://localhost')).toThrow();
  });
  it('projects untrusted history and rejects malformed rows', () => {
    for (const messages of [[null], [{ role: 'user', id: 'u', text: {} }], {}])
      expect(() => projectHistory({ messages })).toThrow();
    const page = projectHistory({
      messages: [{ role: 'assistant', text: 'ok', id: 'm', attachments: 'bad' }],
      approvals: [{ id: 'a' }],
      run: { runId: 'r', stoppable: true },
    });
    expect(page.approvals).toEqual([]);
    expect(page.run?.stoppable).toBe(false);
    expect(page.messages[0].attachments).toBeUndefined();
  });
  it('carries where a turn nobody prompted starts, and nothing but a true mark', () => {
    const row = (id: string, startsTurn: unknown) => ({ role: 'assistant', text: 'ok', id, startsTurn });
    expect(projectHistory({ messages: [row('a', true), row('b', 'yes')] }).messages.map((m) => m.startsTurn)).toEqual([
      true,
      undefined,
    ]);
  });
  it.each([true, false])('single redemption and revocation, write=%s', async (write) => {
    const source = desktop(),
      sink = desktop();
    try {
      const offer = (await source.request('offer', {
        id: 'codex',
        key: 'a',
        scope: JSON.stringify(['codex', 'a']),
        ip: '127.0.0.1',
        write,
      })) as {
        invitation: string;
        id: string;
      };
      const t = (await sink.request('join', offer)) as Thread;
      await expect(sink.request('join', offer)).rejects.toThrow();
      const state = (await sink.request('workspace')) as Workspace;
      const peer = state.agents.find((a) => a.id === t.id)!;
      expect(peer.sessions.map((s) => s.key)).toEqual(['a']);
      expect(t.mode).toBe(write ? 'send' : 'watch');
      const target = { id: t.id, key: t.key };
      expect(await sink.request('history', target)).toMatchObject({ messages: [{ text: 'Hi' }] });
      for (const op of ['grant', 'invite', 'create', 'approve', 'abort', 'artifact', 'offer']) {
        await expect(sink.request(op, target)).rejects.toThrow();
      }
      await expect(sink.request('history', { ...target, key: 'b' })).rejects.toThrow();
      const send = sink.request('send', { ...target, nonce: crypto.randomUUID(), text: 'Hi' });
      if (write) expect(await send).toEqual({ status: 'accepted' });
      else await expect(send).rejects.toThrow();
      await source.request('revoke', { grant: offer.id });
      await expect(sink.request('history', target)).rejects.toThrow();
    } finally {
      source.chat.links.close();
      sink.chat.links.close();
    }
  });
});

it('carries only a fixed refusal code to a nearby computer', async () => {
  let failure: object = Object.assign(Error('/Users/private'), { code: 'send_task_running' });
  const source = desktop({
    ...host,
    call: async (id, method, params) => {
      if (method === 'chat.send') throw failure;
      return host.call(id, method, params);
    },
  });
  const sink = desktop();
  try {
    const offer = await source.request('offer', {
      id: 'codex', key: 'a', scope: JSON.stringify(['codex', 'a']), ip: '127.0.0.1', write: true,
    });
    const { id, key } = await sink.request('join', offer as object) as Thread;
    const send = () => sink.request('send', { id, key, nonce: crypto.randomUUID(), text: 'Hi' })
      .then(() => undefined, (error: Error & { code?: string }) => [error.code, error.message]);
    expect(await send()).toEqual(['send_task_running', '']);
    // Anything else keeps the bodyless answer of earlier versions.
    failure = Object.assign(Error('/Users/private'), { code: 'timeout' });
    expect(await send()).toEqual([undefined, '']);
  } finally {
    source.chat.links.close();
    sink.chat.links.close();
  }
});

it('keeps the named recipient of a shared task without sharing the other Gateway names', async () => {
  const key = 'agent:editor:poster';
  const source = desktop({
    ...host,
    inventory: async () => [
      { id: 'openclaw', backend: 'openclaw', installed: true, label: 'OpenClaw', connected: true },
    ],
    call: async (id, method, p) => {
      if (method === 'agents.list')
        return { defaultId: 'main', agents: [{ id: 'main', name: 'Kite' }, { id: 'editor', name: 'Bento' }] };
      if (method === 'sessions.list') return [{ key, title: 'Poster' }];
      return host.call(id, method, p);
    },
  });
  const sink = desktop();
  try {
    const offer = await source.request('offer', {
      id: 'openclaw', key, scope: JSON.stringify(['openclaw', key]), ip: '127.0.0.1', write: false,
    });
    const joined = await sink.request('join', offer as object) as Thread;
    expect(joined).toMatchObject({ key, title: 'Poster', openClawName: 'Bento', mode: 'watch' });
    const state = await sink.request('workspace') as Workspace;
    expect(state.agents.find((a) => a.id === joined.id)?.sessions).toHaveLength(1);
    expect(JSON.stringify(state)).not.toContain('Kite');
  } finally {
    source.chat.links.close();
    sink.chat.links.close();
  }
});

it('shares only a selected set of conversations across Agents and disconnects the whole device', async () => {
  const source = desktop({
    ...host,
    inventory: async () => [
      ...(await host.inventory()),
      { id: 'pi', backend: 'pi', installed: true, label: 'Pi', connected: true },
    ],
  });
  const sink = desktop();
  try {
    const args = { id: 'pi', key: 'a', scope: JSON.stringify(['pi', 'a']), ip: '127.0.0.1', write: true };
    const extras = [JSON.stringify(['codex', 'b']), JSON.stringify(['codex', 'a'])];
    await expect(source.request('offer', { ...args, additional: [extras[0], extras[0]] })).rejects.toThrow();
    const offer = await source.request('offer', { ...args, additional: extras });
    const joined = (await sink.request('join', offer as object)) as Thread;
    const state = (await sink.request('workspace')) as Workspace;
    const remote = state.agents.filter((a) => a.remoteGroup);
    expect(remote.map((a) => a.sessions.map((t) => t.key))).toEqual([['a', 'b'], ['a']]);
    expect(remote[0].id).not.toBe(remote[1].id);
    expect(joined.id).toBe(remote[1].id);
    const target = { id: remote[1].id, key: 'a' };
    expect(await sink.request('history', target)).toMatchObject({ messages: [{ text: 'Hi' }] });
    await expect(sink.request('history', { ...target, key: 'b' })).rejects.toThrow();
    await sink.request('disconnect', { id: joined.id });
    await expect(sink.request('history', target)).rejects.toThrow();
  } finally {
    source.chat.links.close();
    sink.chat.links.close();
  }
});
