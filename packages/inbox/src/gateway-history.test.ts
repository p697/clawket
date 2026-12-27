import { describe, expect, it } from 'vitest';
import { isSendIdentity, mapGatewayHistoryMessage, mapGatewayHistoryMessages, sendIdentityOfRow } from './gateway-history';
import { toTurns } from './turns';

const KEY = 'agent:main:main';
const user = (id: string, text: string, more: object = {}) => ({ role: 'user', content: text, timestamp: 1_800_000_000_000, __openclaw: { id, ...more } });

describe('rows of an OpenClaw or Hermes history', () => {
  const owner = {
    senderIsOwner: true, senderId: 'gateway-owner',
    senderIdentity: { type: 'profile', id: 'gateway-owner' },
    transport: { clients: [{ id: 'gateway-client', mode: 'ui', displayName: 'Clawket' }] },
  };

  it('keeps direct client messages free of a colleague label without claiming a local send', () => {
    for (const id of ['gateway-client', 'openclaw-ios', 'openclaw-android']) {
      const prompt = user('a', 'Hi', { ...owner, transport: { clients: [{ id, mode: 'ui' }] } });
      const rows = mapGatewayHistoryMessages(KEY, [{ ...prompt, sentLocally: true }]);
      expect(rows[0]?.attribution).toBeUndefined();
      expect(rows[0]?.sentLocally).toBeUndefined();
      expect(toTurns(rows, { agent: 'openclaw' }).turns[0]?.me).toEqual({ text: 'Hi', at: prompt.timestamp });
    }
  });

  it('preserves named senders, other profiles and channel authors even when the gateway calls them owners', () => {
    const author = (more: object, key = KEY) => mapGatewayHistoryMessage(key, user('a', 'Hi', { ...owner, ...more }), 0)?.attribution;
    expect(author({ senderName: 'Alex' })?.sender?.name).toBe('Alex');
    expect(author({ senderUsername: 'alex' })?.sender?.username).toBe('alex');
    expect(author({ senderId: 'guest', senderIdentity: { type: 'profile', id: 'guest' } })?.sender?.id).toBe('guest');
    expect(author({ senderIdentity: { type: 'observation', id: 'gateway-owner', pluginId: 'slack' } })?.channel).toBe('slack');
    expect(author({ transport: { ...owner.transport, channel: 'telegram' } })?.channel).toBe('telegram');
    const group = 'agent:main:discord:group:team';
    expect(author({}, group)?.channel).toBe('discord');
    const channelRows = mapGatewayHistoryMessages(group, [user('a', 'Hi', owner)]);
    expect(toTurns(channelRows, { agent: 'openclaw' }).turns[0]?.me?.from).toEqual({ say: 'name.colleague' });
    expect(author({ transport: {} })?.sender?.id).toBe('gateway-owner');
    const attribution = { channel: 'slack', sender: { id: 'U1', name: 'Kai' } };
    for (const agent of ['hermes', 'openclaw'] as const) {
      const rows = mapGatewayHistoryMessages(KEY, [{ ...user('b', 'Hi', owner), attribution }]);
      expect(toTurns(rows, { agent }).turns[0]?.me?.from).toBe('Kai');
    }
  });

  it('gives a message back the identity our clients sent it with', () => {
    const identities = ['1800000000000_ab12cd', 'nonce-of-4.0-is-no-identity', 'V1StGXR8_Z5jdHi6B-myT'];
    expect(identities.map(isSendIdentity)).toEqual([true, false, true]);
    expect(identities.map((identity) => sendIdentityOfRow(`${identity}:user`))).toEqual([identities[0], undefined, identities[2]]);
    expect([sendIdentityOfRow(identities[0]), sendIdentityOfRow(undefined)]).toEqual([undefined, undefined]);
    const rows = identities.map((identity, index) => mapGatewayHistoryMessage(KEY, user('a', 'Hello', { idempotencyKey: `${identity}:user` }), index));
    expect(rows.map((row) => row?.idempotencyKey)).toEqual([identities[0], `${identities[1]}:user`, identities[2]]);
  });

  it('reads the calls and results that a CLI wrote into one row', () => {
    const rows = mapGatewayHistoryMessages(KEY, [
      user('a', 'Count the files'),
      { role: 'assistant', __openclaw: { id: 'b' }, content: [
        { type: 'text', text: 'Counting.' },
        { type: 'tool_use', id: 'call-1', name: 'Bash', input: { command: 'ls | wc -l' } },
      ] },
      { role: 'user', __openclaw: { id: 'c' }, content: [{ type: 'tool_result', tool_use_id: 'call-1', content: '12', is_error: false }] },
    ]);
    expect(rows.map(({ role, text, tool }) => [role, text, tool?.name, tool?.status])).toEqual([
      ['user', 'Count the files', undefined, undefined],
      ['assistant', 'Counting.', undefined, undefined],
      ['assistant', '', 'Bash', 'running'],
      ['tool', '12', 'Bash', 'success'],
    ]);
  });

  it('marks what a heartbeat wrote, and what follows it', () => {
    const rows = mapGatewayHistoryMessages(KEY, [
      { role: 'assistant', content: 'The disk is almost full.', stopReason: 'stop', __openclaw: { id: 'a', turnBoundary: true } },
      { role: 'assistant', content: 'The sub-agent is done.', stopReason: 'stop', __openclaw: { id: 'b' } },
    ]);
    expect(rows.map(({ heartbeat }) => heartbeat)).toEqual([true, false]);
  });
});
