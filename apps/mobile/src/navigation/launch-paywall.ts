import type { ConnectionState } from '@clawket/agent-protocol';
import type { ConnectedThreadTarget } from '../connection/session-scope';

export type StartupThreadTarget = Readonly<{
  connectionId: string;
  agentId: string;
  sessionKey: string;
  from: 'onboarding' | 'roster';
}>;

type ApprovalSession = Readonly<{
  agentId: string;
  key: string;
  updatedAt: number | null;
  attention?: string | null;
}>;

type ApprovalRosterGroup = Readonly<{
  connection: Readonly<{ id: string }>;
  agents: ReadonlyArray<Readonly<{
    sessions: ReadonlyArray<ApprovalSession>;
  }>>;
}>;

export type StartupNavigationAction =
  | Readonly<{ type: 'wait' | 'stay' }>
  | Readonly<{ type: 'show_update_announcement' }>
  | Readonly<{ type: 'open_thread'; target: StartupThreadTarget; skipLaunchPaywall: boolean }>;

export type ResolveStartupNavigationInput = Readonly<{
  rosterRendered: boolean;
  approvalScanReady: boolean;
  activeState: ConnectionState;
  subscriptionLoading: boolean;
  isPro: boolean;
  launchPaywallShownThisProcess: boolean;
  pendingAutoOpen: StartupThreadTarget | null;
  pendingApproval: StartupThreadTarget | null;
  /** `null` while the one-time cache is still being read; `true` shows the What's New sheet. */
  updateAnnouncementPending?: boolean | null;
}>;

/**
 * Resolves the only root-level startup decision. Pending approvals pre-empt
 * every launch surface, then the Agent someone just paired; the What's New sheet comes next and consumes the
 * once-per-process launch opportunity; all other automatic navigation waits
 * for backend-ready so failed connections remain visibly recoverable on the roster.
 */
export function resolveStartupNavigation(
  input: ResolveStartupNavigationInput,
): StartupNavigationAction {
  if (!input.rosterRendered) return { type: 'wait' };
  return resolveReadyDestination(input);
}

/** Install both routes together for the exact reviewed or directly connected
 * chat. Other startup decisions still wait for the roster. */
export function firstChatStack(
  input: Omit<ResolveStartupNavigationInput, 'rosterRendered' | 'pendingAutoOpen'>,
  target: StartupThreadTarget,
  recipient: ConnectedThreadTarget,
) {
  if (target.from !== 'onboarding' || target.agentId !== recipient.agentId || target.sessionKey !== recipient.sessionKey)
    return;
  if (input.pendingApproval) return;
  const action = resolveReadyDestination({ ...input, pendingAutoOpen: target });
  if (action.type !== 'open_thread' || action.target !== target) return;
  return { index: 1, routes: [{ name: 'Roster' as const }, { name: 'Thread' as const, params: target }] };
}

function resolveReadyDestination(
  input: Omit<ResolveStartupNavigationInput, 'rosterRendered'>,
): StartupNavigationAction {
  if (input.activeState !== 'ready') return { type: 'wait' };
  if (!input.approvalScanReady) return { type: 'wait' };

  // A pending approval consumes this cold-start opportunity before navigation.
  // Once claimed, returning to Roster must not auto-open that approval again.
  if (input.launchPaywallShownThisProcess) {
    if (input.pendingAutoOpen) {
      return {
        type: 'open_thread',
        target: input.pendingAutoOpen,
        skipLaunchPaywall: false,
      };
    }
    return { type: 'stay' };
  }

  if (input.pendingApproval) {
    return {
      type: 'open_thread',
      target: input.pendingApproval,
      skipLaunchPaywall: true,
    };
  }

  // Someone who just paired came to talk to their Agent. Opening it uses up this launch's opportunity,
  // so the announcement waits for the next launch instead of standing in front of the first minute.
  if (input.pendingAutoOpen?.from === 'onboarding') {
    return { type: 'open_thread', target: input.pendingAutoOpen, skipLaunchPaywall: true };
  }

  if (input.subscriptionLoading) return { type: 'wait' };

  if (input.updateAnnouncementPending === null) return { type: 'wait' };
  if (input.updateAnnouncementPending) return { type: 'show_update_announcement' };

  if (input.pendingAutoOpen) {
    return {
      type: 'open_thread',
      target: input.pendingAutoOpen,
      skipLaunchPaywall: false,
    };
  }

  return { type: 'stay' };
}

/** True only when roster evidence was refreshed after the current ready transition. */
export function isApprovalScanFresh(
  source: 'live' | 'watch' | 'cache' | undefined,
  syncedAt: number | undefined,
  lastReadyAt: number | null | undefined,
): boolean {
  return source === 'live'
    && typeof syncedAt === 'number'
    && typeof lastReadyAt === 'number'
    && syncedAt >= lastReadyAt;
}

export const LAUNCH_PAYWALL_DELAY_MS = 500;

/** Starts the delay only after both the Roster is rendered and the backend is ready. */
export function remainingLaunchPaywallDelay(
  now: number,
  lastReadyAt: number | null,
  rosterRenderedAt: number | null,
): number {
  if (lastReadyAt === null || rosterRenderedAt === null) return LAUNCH_PAYWALL_DELAY_MS;
  const eligibleAt = Math.max(lastReadyAt, rosterRenderedAt);
  return Math.max(0, (eligibleAt + LAUNCH_PAYWALL_DELAY_MS) - now);
}

/** Selects the newest actionable approval on the active connection only. */
export function findPendingApprovalTarget(
  roster: ReadonlyArray<ApprovalRosterGroup>,
  activeConnectionId: string | null,
): StartupThreadTarget | null {
  if (!activeConnectionId) return null;
  const group = roster.find((candidate) => candidate.connection.id === activeConnectionId);
  if (!group) return null;

  const newest = group.agents
    .flatMap((agent) => agent.sessions)
    .filter((session) => session.attention === 'approval')
    .sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0))[0];
  if (!newest) return null;

  return {
    connectionId: activeConnectionId,
    agentId: newest.agentId,
    sessionKey: newest.key,
    from: 'roster',
  };
}
