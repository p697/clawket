import type { ButlerRow } from './butler';
import { addressOf } from './model';

// Butler notifications: rows in, notices out. A notice carries the Agent's
// name and a fixed phrase only. A conversation title can repeat the first
// prompt and a notification can show on a locked screen, so it stays out,
// along with message text, tool output, paths and secrets.
export type Notice = { title: string; body: string; scope?: string };
type Kind = 'approval' | 'input' | 'failed' | 'done';
type Change = { kind: Kind; row: ButlerRow };
type Outcome = 'failed' | 'stopped';

const phrases: Record<Kind, string> = {
  approval: '在等你点头',
  input: '在等你回答',
  failed: '出了问题',
  done: '干完了',
};
const order: Kind[] = ['approval', 'input', 'failed', 'done'];
// A connection that was away for longer starts from a fresh baseline.
const memory = 120_000;
const windowMs = 60_000;
const perWindow = 3;
const burst = 3;
const held = 24;
const hints = 64;

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

// How a run ended, from fixed fields of a host event: badly, stopped by a
// person, or `clear` for a new or normally finished run, which retires an
// older hint. Without a hint the catalog alone decides.
export function outcome(
  id: string,
  event: unknown,
): { address: string; result: Outcome | 'clear' } | undefined {
  const frame = record(event);
  const { type, stopReason, state, sessionKey } = record(frame.payload);
  if (!id || typeof sessionKey !== 'string' || !sessionKey) return;
  const reason =
    type === 'run_finished' ? stopReason : type === 'run_started' ? 'started' : frame.event === 'chat' ? state : '';
  const result =
    reason === 'error'
      ? 'failed'
      : reason === 'cancelled' || reason === 'aborted'
        ? 'stopped'
        : reason === 'started' || reason === 'end_turn' || reason === 'max_tokens' || reason === 'final'
          ? 'clear'
          : undefined;
  return result && { address: addressOf({ id, key: sessionKey }), result };
}

function single({ kind, row }: Change): Notice {
  return {
    title: row.agent,
    body: phrases[kind],
    scope: row.scope,
  };
}
function summary(changes: Change[]): Notice {
  const asking = changes.filter((c) => c.kind === 'approval' || c.kind === 'input').length;
  const failed = changes.filter((c) => c.kind === 'failed').length;
  const done = changes.length - asking - failed;
  const facts = [
    asking && asking + ' 个在等你',
    failed && failed + ' 个出了问题',
    done && done + ' 个干完了',
  ].filter(Boolean);
  const first = [...changes].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
  return { title: 'Clawket', body: facts.slice(0, 2).join(' · '), scope: first.row.scope };
}

export class Notices {
  private rows = new Map<string, { state: ButlerRow['state']; need?: string; at: number; connection: string }>();
  private connections = new Map<string, number>();
  private outcomes = new Map<string, { result: Outcome; at: number }>();
  private waiting: Change[] = [];
  private sent: number[] = [];

  // Record how a run ended before the catalog shows that it is idle.
  settle(address: string, result: Outcome | 'clear', now: number) {
    this.outcomes.delete(address);
    if (result === 'clear') return;
    this.outcomes.set(address, { result, at: now });
    if (this.outcomes.size > hints) this.outcomes.delete(this.outcomes.keys().next().value!);
  }

  // A lost socket ends its runs without a result. Its next catalog is a baseline.
  forget(connection?: string) {
    if (!connection) {
      this.rows.clear();
      this.connections.clear();
      this.waiting = [];
      return;
    }
    this.connections.delete(connection);
    for (const [scope, row] of this.rows) if (row.connection === connection) this.rows.delete(scope);
    this.waiting = this.waiting.filter((c) => c.row.connection !== connection);
  }

  /**
   * Compare one snapshot with the last. The first snapshot of a connection
   * never notifies. `mute` (the person is looking, or turned notices off)
   * still records the state, so nothing is replayed later.
   */
  observe(rows: readonly ButlerRow[], connections: readonly string[], now: number, mute = false): Notice[] {
    const changes: Change[] = [];
    const current = new Map<string, ButlerRow>();
    for (const row of rows) {
      if (row.remote) continue;
      current.set(row.scope, row);
      const known = (this.connections.get(row.connection) ?? -Infinity) >= now - memory;
      const last = this.rows.get(row.scope);
      const before = known && last && last.at >= now - memory ? last : undefined;
      this.rows.set(row.scope, { state: row.state, need: row.need, at: now, connection: row.connection });
      if (!known) continue;
      const hint = this.outcomes.get(row.address);
      const ended = hint && hint.at >= now - memory ? hint.result : undefined;
      if (row.state === 'waiting') {
        if (row.need && (before?.state !== 'waiting' || before.need !== row.need))
          changes.push({ kind: row.need, row });
      } else if (row.state === 'trouble') {
        if (before && before.state !== 'trouble') changes.push({ kind: 'failed', row });
      } else if (row.state === 'idle' && before) {
        if (before.state === 'working' && ended !== 'stopped')
          changes.push({ kind: ended === 'failed' ? 'failed' : 'done', row });
        else if (before.state === 'waiting' && ended === 'failed') changes.push({ kind: 'failed', row });
      }
      if (row.state !== 'working' && row.state !== 'waiting') this.outcomes.delete(row.address);
    }
    for (const id of connections) this.connections.set(id, now);
    for (const [scope, row] of this.rows) if (row.at < now - memory) this.rows.delete(scope);
    for (const [id, at] of this.connections) if (at < now - memory) this.connections.delete(id);
    for (const [address, hint] of this.outcomes) if (hint.at < now - memory) this.outcomes.delete(address);

    if (mute) {
      this.waiting = [];
      return [];
    }
    // Keep the newest change per conversation, and drop a held request that
    // was answered while the notice waited for its turn.
    const latest = new Map<string, Change>();
    for (const change of [...this.waiting, ...changes]) latest.set(change.row.scope, change);
    const pending = [...latest.values()].filter(({ kind, row }) => {
      if (kind !== 'approval' && kind !== 'input') return true;
      const live = current.get(row.scope);
      return live?.state === 'waiting' && live.need === kind;
    });
    this.waiting = [];
    if (!pending.length) return [];
    this.sent = this.sent.filter((at) => at > now - windowMs);
    const room = perWindow - this.sent.length;
    if (room <= 0) {
      this.waiting = pending.slice(-held);
      return [];
    }
    const notices = pending.length >= burst || pending.length > room ? [summary(pending)] : pending.map(single);
    for (let i = 0; i < notices.length; i++) this.sent.push(now);
    return notices;
  }
}
