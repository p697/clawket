import { getGatewayBackendDescriptor } from '@clawket/agent-protocol';
import { recipientLabels, recipientPreview } from '../../chat/recipientLabels';
import { numberedAgent } from '../../chat/rosterLabels';
import { matchesRecipient, quoteProject, quoteSource } from '../../chat/messageQuote';
import type { ConnectionRuntimeSnapshot } from '../../connection';
import type { ManualSessionEntry } from '../../services/manual-sessions';
import { buildInbox, inboxRecipientTitle, inboxSources } from '../Roster/inbox';
import { rosterBackendAccessibilityName, type RosterDisplayRow } from '../Roster/model';

export type ChatAddress = Pick<RosterDisplayRow, 'connectionId' | 'agentId' | 'sessionKey'>;
export type ChatAccess = Readonly<{
  canAccessAgent: (connectionId: string, agentId: string) => boolean;
  manualSessions: readonly ManualSessionEntry[];
  fullHistory: boolean;
}>;

export type ForwardTarget = ChatAddress & Pick<RosterDisplayRow, 'name' | 'backendKind' | 'avatarName' | 'emoji' | 'avatarUrl'> & Readonly<{
  /** Includes the connection generation and physical session when the server supplies it. */
  identity: string;
  description: string;
  /** Session number takes precedence when the session and Agent names match. */
  titleNumber?: number;
  preview?: string;
  project?: string;
}>;

export function sameChat(a: ChatAddress, b: ChatAddress) {
  return a.connectionId === b.connectionId && a.agentId === b.agentId && a.sessionKey === b.sessionKey;
}

const address = (connection: string, agent: string, session: string) => JSON.stringify([connection, agent, session]);

/** Only while choosing or validating a recipient. No activation, history or destination draft reads. */
export function forwardChats(snapshot: ConnectionRuntimeSnapshot, access: ChatAccess) {
  const sources = inboxSources(snapshot);
  if (!snapshot.initialized || !sources.chat) return [];
  const { roster } = snapshot;
  const { chats } = buildInbox(roster, { ...sources, ...access });
  const bindings = new Map<string, { identity: string; project?: string } | null>();
  for (const { connection, agents } of roster) {
    for (const { agent, sessions } of agents) {
      for (const session of sessions) {
        if (agent.connectionId !== connection.id || session.connectionId !== connection.id
          || session.agentId !== agent.agentId) continue;
        const key = address(connection.id, agent.agentId, session.key);
        // Two records claiming one route must not be resolved by list order.
        bindings.set(key, bindings.has(key) ? null : {
          identity: JSON.stringify([
            key, connection.backendKind, connection.transportKind, connection.environment,
            connection.createdAt, session.sessionId, session.project?.id,
          ]),
          project: quoteProject(session.project),
        });
      }
    }
  }
  const choices: ForwardTarget[] = [];
  for (const row of chats) {
    if (row.canCompose !== true) continue;
    const { connectionId, agentId, sessionKey, backendKind, avatarName, emoji, avatarUrl } = row;
    const binding = bindings.get(address(connectionId, agentId, sessionKey));
    if (!binding) continue;
    const name = inboxRecipientTitle(row);
    const description = [...new Set([
      avatarName && (name !== avatarName || row.recipientOrdinal) ? numberedAgent(avatarName, row.agentNumber) : undefined,
      rosterBackendAccessibilityName(row), binding.project, row.connectionLabel,
    ].filter(part => part && part !== name))].join(' · ');
    choices.push({
      connectionId, agentId, sessionKey, name, backendKind, avatarName, emoji, avatarUrl, ...binding, description,
      titleNumber: row.recipientOrdinal ?? (name === avatarName ? row.agentNumber : undefined),
      preview: recipientPreview(row.recipientOrdinal, row.preview),
    });
  }
  return choices;
}

export function forwardReview(snapshot: ConnectionRuntimeSnapshot, access: ChatAccess, source: ChatAddress) {
  if (source.connectionId !== snapshot.activeConnectionId) return;
  const chats = forwardChats(snapshot, access);
  const from = chats.find(item => sameChat(item, source));
  if (!from) return;
  const product = (item: ForwardTarget) => getGatewayBackendDescriptor(item.backendKind).label;
  const duplicate = recipientLabels(chats, row => row.name, product, row => row.identity).get(from);
  return {
    source: from.identity,
    chat: quoteSource(from.name, from.sessionKey, product(from), duplicate),
    project: duplicate && from.project,
    targets: chats.filter(item => item !== from),
  };
}

export function matchForwardTargets(targets: readonly ForwardTarget[], search: string) {
  return targets.filter(({ name, titleNumber, description, preview }) =>
    matchesRecipient(search, numberedAgent(name, titleNumber), description, preview));
}
