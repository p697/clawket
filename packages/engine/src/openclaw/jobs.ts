import { json, list, text } from './read';
import { GatewayError, type Wire } from './wire';

const KEPT = 10_000;

/**
 * The schedules whose last run failed, by the key of their conversation. Its history does not say so where a run
 * failed before its first word.
 */
export class FailedJobs {
  private known?: { at: number; keys: Promise<ReadonlySet<string>> };

  constructor(private readonly wire: Pick<Wire, 'has' | 'request'>) {}

  /** Rejects when nobody can tell. */
  async has(session: string, usual: string): Promise<boolean> {
    if (!this.known || Date.now() - this.known.at >= KEPT) {
      const known = this.known = { at: Date.now(), keys: this.read(usual) };
      known.keys.catch(() => {
        if (this.known === known) this.known = undefined;
      });
    }
    return (await this.known.keys).has(session);
  }

  private async read(usual: string): Promise<ReadonlySet<string>> {
    if (!this.wire.has('cron.list')) return new Set();
    const every = { includeDisabled: true };
    const { jobs } = await this.wire.request('cron.list', { ...every, lastRunStatus: 'error', limit: 200 }).catch((error: unknown) => {
      // An older one has no filter, and gives them all.
      if (error instanceof GatewayError && error.code === 'INVALID_REQUEST') return this.wire.request('cron.list', every);
      throw error;
    });
    return new Set(list(jobs).map(json).flatMap(({ agentId, id, state }) => {
      const { lastRunStatus, lastStatus } = json(state);
      return (lastRunStatus ?? lastStatus) === 'error' ? [`agent:${text(agentId) ?? usual}:cron:${String(id)}`] : [];
    }));
  }
}
