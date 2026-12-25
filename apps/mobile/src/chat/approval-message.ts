import type { ApprovalRequest } from '@clawket/agent-protocol';
import type { UiApproval, UiMessage } from '../types/chat';

/** The conversation row that shows a waiting approval, from a live event or a pending list. */
export function approvalMessage(approval: ApprovalRequest, now: () => number): UiMessage {
  return {
    id: `approval_${approval.id}`,
    role: 'system',
    text: '',
    timestampMs: approval.kind === 'pair' ? approval.receivedAtMs : now(),
    approval: approvalCard(approval),
  };
}

function approvalCard(approval: ApprovalRequest): UiApproval {
  if (approval.kind === 'pair') return { ...approval, status: 'pending' };
  if (approval.kind === 'plugin') {
    return {
      kind: 'plugin',
      id: approval.id,
      // The card's scrolling well holds everything under review, so nothing is allowed unseen.
      command: approval.detail ? `${approval.title}\n\n${approval.detail}` : approval.title,
      category: 'permissions',
      reason: approval.description,
      decisions: approval.decisions,
      expiresAtMs: approval.expiresAtMs,
      status: 'pending',
    };
  }
  return {
    kind: 'exec',
    id: approval.id,
    command: approval.command,
    category: approval.category,
    reason: approval.reason,
    decisions: approval.decisions,
    cwd: approval.cwd,
    host: approval.host,
    expiresAtMs: approval.expiresAtMs,
    status: 'pending',
  };
}
