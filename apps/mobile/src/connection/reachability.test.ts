import { reachabilityAfter, resolveConnectionOutage, type Reachability, type ReachabilityEvidence } from './reachability';

const unknown: Reachability = { computer: 'unknown', lastSeenAt: null, agentStopped: false };
const after = (...evidence: ReachabilityEvidence[]) => evidence.reduce(reachabilityAfter, unknown);
const outage = (reachability: Reachability, trying = false, networkOffline = false) =>
  resolveConnectionOutage({ ready: false, trying, networkOffline, reachability });

describe('connection reachability', () => {
  it('names the computer, with the last time it was seen', () => {
    expect(outage(after({ kind: 'computer', online: false, lastSeenAt: 1_767_139_200_000 }), true))
      .toEqual({ kind: 'computer-offline', lastSeenAt: 1_767_139_200_000 });
  });

  it('keeps the date when the Relay also refuses the request', () => {
    expect(after({ kind: 'computer', online: false, lastSeenAt: 5 }, { kind: 'computer', online: false }).lastSeenAt).toBe(5);
  });

  it('blames the assistant only when the computer is known to be on', () => {
    expect(outage(after({ kind: 'computer', online: true }, { kind: 'silent' }))).toEqual({ kind: 'agent-stopped' });
    expect(outage(after({ kind: 'agent-stopped' }))).toEqual({ kind: 'agent-stopped' });
    // An older Relay says nothing about the computer, before or after a working connection.
    expect(outage(after({ kind: 'silent' }))).toEqual({ kind: 'unreachable' });
    expect(outage(after({ kind: 'computer', online: true }, { kind: 'ready' }, { kind: 'silent' }))).toEqual({ kind: 'unreachable' });
  });

  it('puts the phone itself first and says nothing when connected', () => {
    const offline = after({ kind: 'computer', online: false });
    expect(outage(offline, false, true)).toEqual({ kind: 'no-network' });
    expect(resolveConnectionOutage({ ready: true, trying: false, networkOffline: true, reachability: offline })).toBeNull();
    expect(outage(unknown, true)).toEqual({ kind: 'connecting' });
  });
});
