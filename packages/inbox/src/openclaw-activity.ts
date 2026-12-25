/** What a Gateway says about the times of a conversation. */
type ClockRow = { readonly updatedAt?: unknown; readonly lastInteractionAt?: unknown; readonly lastActivityAt?: unknown };

export function normalizeSessionUpdatedAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

export type OpenClawSessionMapOptions = Readonly<{
  /** An older Gateway only provides the time of the last record write. */
  legacyActivity?: boolean;
}>;

/** One instance per connection. Sparse lists must not re-enable the legacy fallback. */
export class OpenClawActivityClock {
  private hasHumanActivityClock = false;

  observe(sessions: readonly ClockRow[]): OpenClawSessionMapOptions {
    this.hasHumanActivityClock ||= sessions.some((session) => (
      typeof session.lastInteractionAt === 'number' || typeof session.lastActivityAt === 'number'
    ));
    return { legacyActivity: !this.hasHumanActivityClock };
  }
}

/** A message from another client can arrive after the last completed reply.
 * Neither timestamp advances for heartbeats or metadata changes. */
export function resolveOpenClawActivityAt(
  session: ClockRow,
  options: OpenClawSessionMapOptions = {},
): number | null {
  const interaction = normalizeSessionUpdatedAt(session.lastInteractionAt);
  const activity = normalizeSessionUpdatedAt(session.lastActivityAt);
  if (interaction === null && activity === null) {
    return options.legacyActivity ? normalizeSessionUpdatedAt(session.updatedAt) : null;
  }
  return Math.max(interaction ?? 0, activity ?? 0);
}
