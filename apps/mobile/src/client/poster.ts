import type { Up } from '@clawket/inbox';
import type { AppServices } from '../app/services-context';
import { readableConversation } from './favorites';

/** The native sheet previews just the assistant text the reader selected. Its identity comes from the account. */
export function selectedReply(services: AppServices, message: Extract<Up, { t: 'poster' }>) {
  const target = readableConversation(services, message.key);
  if (!target || message.turns.length !== 1) return;
  const replies = message.turns[0]?.reply;
  if (!Array.isArray(replies) || replies.length !== 1) return;
  const reply = replies[0];
  if (typeof reply?.id !== 'string' || !reply.id || typeof reply.text !== 'string' || !reply.text.trim()) return;
  const group = services.connections.roster.find(one => one.connection.id === target.connectionId);
  const agent = group?.agents.find(one => one.agent.agentId === target.agentId)?.agent;
  if (!agent || !group) return;
  return {
    agentName: agent.name, agentEmoji: agent.emoji, agentPlatform: group.connection.backendKind,
    agentAvatarUri: agent.avatarUrl, messageText: reply.text,
    timestampMs: typeof reply.at === 'number' && Number.isFinite(reply.at) && reply.at > 0 ? reply.at : undefined,
  };
}
