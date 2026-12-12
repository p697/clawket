import { describe, it, expect, vi } from 'vitest';
import { Chat } from '../src/chat';
import { invitation, privateAddress, projectHistory } from '../src/links';
import type { Host, Thread, Workspace } from '../src/model';

vi.mock('node:os', async (original) => ({
  ...(await original<typeof import('node:os')>()),
  networkInterfaces: () => ({ test: [{ address: '127.0.0.1', internal: false }] }),
}));
const host: Host = {
  inventory: async () => [{ id: 'codex', backend: 'codex', installed: true, label: 'Codex', connected: true }],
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
function desktop() {
  const chat = new Chat(host, { pickDirectory: async () => undefined, openBrowser: () => {} });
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
  it.each([true, false])('single redemption and revocation, write=%s', async (write) => {
    const source = desktop(),
      sink = desktop();
    try {
      const offer = (await source.request('offer', { id: 'codex', key: 'a', ip: '127.0.0.1', write })) as {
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
