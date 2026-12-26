import type { FromHost, Up } from '@clawket/inbox';
import type { AppServices } from '../app/services-context';
import { isFreeSearchSession } from '../screens/Search/model';
import { MessageFavoritesService } from '../services/message-favorites';
import { isGraceActive } from '../utils/pro';
import { destination } from './pages';

export function readableConversation(services: AppServices, key: string) {
  const target = destination(services.connections, key);
  const { roster } = services.connections;
  const { manualSessions } = services.classic;
  if (!target || services.permissionsLoading || !services.canAccessRosterAgent(target.connectionId, target.agentId)
    || (!services.isPro && !isGraceActive(services.entitlement)
      && !isFreeSearchSession({ roster, manualSessions }, target.connectionId, target.agentId, target.sessionKey))) {
    return undefined;
  }
  return target;
}

/** A favorite belongs to a concrete saved account, Agent and session, even across interface changes. */
export async function answerFavorites(services: AppServices, m: Extract<Up, { t: 'favorite' | 'favorites' }>, send: (message: FromHost) => void) {
  const { ask } = m;
  if (!ask) return;
  const target = readableConversation(services, m.key);
  const { roster } = services.connections;
  if (!target) {
    return send({ t: 'answer', ask, ok: false, code: 'denied' });
  }
  const { connectionId, agentId, sessionKey } = target;
  try {
    if (m.t === 'favorites') {
      const saved = await MessageFavoritesService.listFavorites();
      const replies = saved.filter(item => item.gatewayConfigId === connectionId && item.agentId === agentId
        && item.sessionKey === sessionKey && item.role === 'assistant').map(item => item.messageId);
      return send({ t: 'answer', ask, ok: true, r: [...new Set(replies)] });
    }
    if (!m.reply || !m.text.trim()) return send({ t: 'answer', ask, ok: false, code: 'failed' });
    const person = roster.find(group => group.connection.id === connectionId)?.agents.find(row => row.agent.agentId === agentId);
    await MessageFavoritesService.setReply({
      gatewayConfigId: connectionId, agentId, sessionKey, agentName: person?.agent.name,
      message: { id: m.reply, role: 'assistant', text: m.text },
    }, m.on);
    send({ t: 'answer', ask, ok: true, r: true });
  } catch {
    send({ t: 'answer', ask, ok: false, code: 'failed' });
  }
}
