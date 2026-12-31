import { outageCopy } from './outage-copy';

const t = ((key: string, options: Record<string, unknown> = {}) => key.replace(/\{\{(\w+)\}\}/g, (_, name: string) => String(options[name]))) as unknown as Parameters<typeof outageCopy>[0];
const now = new Date(2026, 11, 31, 9).getTime();
const say = (outage: Parameters<typeof outageCopy>[1]) => outageCopy(t, outage, { product: 'Hermes', locale: 'en-US', now });

describe('outage copy', () => {
  it('dates an offline computer only when the Relay said when', () => {
    const seen = say({ kind: 'computer-offline', lastSeenAt: new Date(2026, 11, 30, 22, 14).getTime() });
    expect(seen.line).toContain('Last seen Yesterday');
    expect(seen.detail).toMatch(/^Last seen/);
    expect(seen.status).toBe('Computer is offline');
    expect(say({ kind: 'computer-offline', lastSeenAt: null }).line).toBe('Computer is offline');
  });

  it('blames the assistant only when the computer answered for it, and never guesses', () => {
    expect(say({ kind: 'agent-stopped' }).line).toBe('The computer is on, but Hermes is not running');
    expect(say({ kind: 'unreachable' }).line).toBe('Could not reach the computer');
    expect(say({ kind: 'no-network' }).steps).toHaveLength(1);
    expect(say({ kind: 'connecting' }).steps).toEqual([]);
  });
});
