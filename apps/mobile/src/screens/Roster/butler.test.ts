import { buildButler } from './butler';
import type { RosterDisplayRow } from './model';

function row(patch: Partial<RosterDisplayRow> = {}): RosterDisplayRow {
  return {
    key: `row:${patch.connectionId ?? 'one'}:${patch.agentId ?? 'main'}:${patch.sessionKey ?? 'main'}`,
    kind: 'conversation',
    connectionId: 'one',
    backendKind: 'codex',
    agentId: 'main',
    sessionKey: 'main',
    name: 'Main',
    lastActivityAt: 1,
    syncedAt: null,
    unreadCount: 0,
    attention: null,
    working: false,
    cached: false,
    locked: false,
    agentPinned: false,
    ...patch,
  } as RosterDisplayRow;
}

describe('buildButler', () => {
  it('has nothing to say when nothing waits, fails or runs', () => {
    expect(buildButler({ needs: [], working: [] }, [row()])).toEqual({ mood: 'quiet', facts: [] });
    expect(buildButler({ needs: [], working: [] }, [])).toEqual({ mood: 'quiet', facts: [] });
  });

  it('leads with what waits for the user, then failures, then work, and says at most two things', () => {
    const waiting = row({ sessionKey: 'ask', attention: 'approval' });
    const running = [row({ connectionId: 'two', sessionKey: 'a', working: true }), row({ connectionId: 'two', sessionKey: 'b', working: true })];
    const failed = row({ kind: 'agent', connectionId: 'three', attention: 'error' });

    const all = buildButler({ needs: [waiting], working: running }, [failed]);
    expect(all.mood).toBe('needs_you');
    expect(all.facts.map(({ kind, count }) => [kind, count])).toEqual([['needs_you', 1], ['trouble', 1]]);
    expect(all.facts[0]?.row).toBe(waiting);

    const noRequest = buildButler({ needs: [], working: running }, [failed]);
    expect(noRequest.mood).toBe('trouble');
    expect(noRequest.facts.map(({ kind, count }) => [kind, count])).toEqual([['trouble', 1], ['working', 2]]);

    const onlyWork = buildButler({ needs: [], working: running }, []);
    expect(onlyWork).toMatchObject({ mood: 'working', facts: [{ kind: 'working', count: 2, row: running[0] }] });
  });

  it('counts a failing Agent once and only from rows that are current and usable', () => {
    const rows = [
      row({ kind: 'agent', attention: 'cron_failed' }),
      row({ kind: 'conversation', sessionKey: 'pinned', attention: 'error' }),
      row({ kind: 'agent', connectionId: 'saved', attention: 'error', cached: true }),
      row({ kind: 'agent', connectionId: 'locked', attention: 'error', locked: true }),
      row({ kind: 'agent', connectionId: 'asks', attention: 'error' }),
    ];
    const waiting = row({ connectionId: 'asks', sessionKey: 'ask', attention: 'input' });

    const butler = buildButler({ needs: [waiting], working: [] }, rows);

    expect(butler.facts.map(({ kind, count }) => [kind, count])).toEqual([['needs_you', 1], ['trouble', 1]]);
    expect(butler.facts[1]?.row).toBe(rows[0]);
    // A computer the phone is not connected to right now reports nothing.
    expect(buildButler({ needs: [], working: [] }, rows, (id) => id !== 'one' && id !== 'asks')).toEqual({ mood: 'quiet', facts: [] });
  });
});
