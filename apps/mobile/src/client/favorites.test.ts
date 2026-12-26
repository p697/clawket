import type { AppServices } from '../app/services-context';
import { sourceIdOf } from '../inbox-source/ids';
import { MessageFavoritesService } from '../services/message-favorites';
import { selectedReply } from './poster';
import { answerFavorites } from './favorites';

jest.mock('../utils/notice-alert', () => ({ showNoticeAlert: jest.fn() }));
jest.mock('../services/message-favorites', () => ({ MessageFavoritesService: { listFavorites: jest.fn(), setReply: jest.fn() } }));

const connection = { id: 'saved', backendKind: 'hermes' };
const agent = { agentId: 'main', connectionId: 'saved', name: 'Helper', mainSessionKey: 'main' };
const services = {
  classic: { manualSessions: [] }, entitlement: { graceUntil: null, isPro: false }, isPro: false,
  canAccessRosterAgent: () => true,
  connections: { connections: [connection], roster: [{ connection, agents: [{ agent, sessions: [
    { key: 'main', connectionId: 'saved', agentId: 'main' }, { key: 'imported', connectionId: 'saved', agentId: 'main' },
  ] }] }] },
} as unknown as AppServices;
const ask = 'x';
const base = { v: 1, run: 'r', ask, key: sourceIdOf('saved') + '/hermes:main' } as const;
const send = jest.fn();
beforeEach(() => jest.clearAllMocks());

test('reads only assistant replies saved in the requested computer, Agent and conversation', async () => {
  const original = { gatewayConfigId: 'saved', agentId: 'main', sessionKey: 'main', role: 'assistant', messageId: 'old' };
  jest.mocked(MessageFavoritesService.listFavorites).mockResolvedValueOnce([
    original, { ...original, role: 'user', messageId: 'question' },
    { ...original, gatewayConfigId: 'other', messageId: 'private' }, { ...original, agentId: 'other', messageId: 'secret' },
  ] as Awaited<ReturnType<typeof MessageFavoritesService.listFavorites>>);
  await answerFavorites(services, { ...base, t: 'favorites' }, send);
  expect(send).toHaveBeenCalledWith({ t: 'answer', ask, ok: true, r: ['old'] });
  await answerFavorites(services, { ...base, t: 'favorite', reply: 'reply', text: 'ok', turn: 'prompt', on: true }, send);
  expect(MessageFavoritesService.setReply).toHaveBeenCalledWith({
    gatewayConfigId: 'saved', agentName: 'Helper', agentId: 'main', sessionKey: 'main',
    message: { role: 'assistant', text: 'ok', id: 'reply' },
  }, true);
});

test('refuses stale, inaccessible, preview-only or not-yet-authorized requests before reading the favorites store', async () => {
  for (const props of [{ permissionsLoading: true }, { canAccessRosterAgent: () => false }]) {
    await answerFavorites({ ...services, ...props }, { ...base, t: 'favorites' }, send);
  }
  for (const session of ['gone', 'imported']) {
    await answerFavorites(services, { ...base, t: 'favorites', key: base.key.replace(':main', ':' + session) }, send);
  }
  expect(MessageFavoritesService.listFavorites).not.toHaveBeenCalled();
  expect(send).toHaveBeenCalledTimes(4);
  expect(send).toHaveBeenCalledWith({ t: 'answer', ask, ok: false, code: 'denied' });
});

test('poster preview uses the saved identity and exactly one readable assistant extract', () => {
  const reply = { id: 'reply', text: 'Only this line', at: 5 };
  const message = { ...base, turns: [{ id: 't', reply: [reply], me: { text: 'private' } }], t: 'poster' as const };
  expect(selectedReply(services, message)).toEqual({
    agentName: 'Helper', agentPlatform: 'hermes', messageText: 'Only this line', timestampMs: 5,
  });
  expect(selectedReply({ ...services, permissionsLoading: true }, message)).toBeUndefined();
  expect(selectedReply({ ...services, canAccessRosterAgent: () => false }, message)).toBeUndefined();
  expect(selectedReply(services, { ...message, key: base.key.replace('main', 'imported') })).toBeUndefined();
  expect(selectedReply(services, { ...message, turns: [{ id: 't', reply: [reply, reply] }] })).toBeUndefined();
  expect(selectedReply(services, { ...message, turns: [{ id: 't', reply: [] }] })).toBeUndefined();
});
